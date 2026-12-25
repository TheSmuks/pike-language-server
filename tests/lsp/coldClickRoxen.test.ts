/**
 * The first Ctrl+click in a Roxen module, on names Roxen's loader adds to
 * every program with add_constant().
 *
 * The fixture is a Roxen tree cut down to the declarations each case needs;
 * the names and where they are registered are those of Roxen 6.1's
 * base_server/roxenloader.pike. The last group checks the server's table of
 * names against the real tree, and runs only with ROXEN_HOME set.
 */

import { describe, test, expect, beforeAll } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestServer } from "./helpers";
import { coldClick, writeProject } from "../helpers/definitionClicks";
import { roxenHome } from "../helpers/roxenAvailable";
import { WorkspaceIndex } from "../../server/src/features/workspaceIndex";
import { ModificationSource } from "../../server/src/features/workspaceTypes";
import { initParser, parse } from "../../server/src/parser";
import { resolveGlobalName } from "../../server/src/features/globalNames";
import { liveSymbolTable } from "../../server/src/features/liveSymbolTable";
import { LOADER_GLOBAL_NAMES, LOADER_LEFT_OUT } from "../../server/src/features/roxenLoaderGlobals";
import { decodeSource } from "../../server/src/util/sourceDecoder";
import { uriToPath } from "../../server/src/util/uri";

const MODULE = [
  "#include <module.h>",
  'inherit "module";',
  "void f(RequestID id, Configuration c) {",
  "  id->not_query; // member",
  "  id->conf->query_name(); // conf",
  "  c->query_name(); // configuration",
  '  report_debug("x"); // report',
  '  werror("x"); // renamed',
  "  roxen->start_time; // object",
  "  roxenp()->start_time; // function",
  "  RXML.Type t; // module",
  "  NOCACHE(); // macro",
  "  roxen.Task job; // task",
  "  rm(\"x\"); // builtin",
  "  destruct(id); // c code",
  "  Hidden h; // protected",
  "  id->misc->not_query; // key",
  "}",
].join("\n");

describe("a module in a Roxen tree", () => {
  let root: string;
  beforeAll(() => {
    root = writeProject({
      "server/etc/include/version.h": 'constant roxen_ver = "6.1";\n#define roxen_build "0"\n',
      "server/etc/include/module.h": "#include <roxen.h>\n",
      "server/etc/include/roxen.h": "#define NOCACHE() 1\n",
      "server/etc/modules/RXML.pmod/module.pmod": "class Type { }\n",
      "server/base_server/roxen.pike": "int start_time;\nclass Task { }\n",
      "server/base_server/module.pike": "int module_type;\n",
      "server/base_server/configuration.pike": 'string query_name() { return "c"; }\n',
      "server/base_server/throttler.pike": "void destruct() { }\n",
      "server/base_server/prototypes.pike": [
        "class Configuration { string query_name(); }",
        "class RequestID { string not_query; Configuration conf; mapping misc; }",
        "protected class Hidden { }",
      ].join("\n"),
      "server/base_server/roxenloader.pike": [
        "void report_debug(string msg) { }",
        "void roxen_perror(string msg) { }",
        "int rm(string file) { return 1; }",
        "void create() {",
        '  add_constant("report_debug", report_debug);',
        '  add_constant("werror", roxen_perror);',
        '  add_constant("r_rm", rm);',
        '  add_constant("roxenp", lambda() { return roxen; });',
        "}",
      ].join("\n"),
      "server/modules/test.pike": MODULE,
      "server/bin/tool.pike": 'int main() { report_debug("x"); }\n',
    });
  });
  const click = (marker: string, name: string) => coldClick(root, "server/modules/test.pike", marker, name);
  const requestId = "class RequestID { string not_query; Configuration conf; mapping misc; }";

  test.each([
    ["void f(", "RequestID", `prototypes.pike: ${requestId}`],
    ["// member", "not_query", `prototypes.pike: ${requestId}`],
    ["void f(", "Configuration", "configuration.pike"],
    // `conf` is declared in prototypes.pike, so its type is the one there.
    ["// conf", "query_name", "prototypes.pike: class Configuration { string query_name(); }"],
    ["// configuration", "query_name", 'configuration.pike: string query_name() { return "c"; }'],
    ["// report", "report_debug", "roxenloader.pike: void report_debug(string msg) { }"],
    ["// renamed", "werror", "roxenloader.pike: void roxen_perror(string msg) { }"],
    ["// object", "roxen", "roxen.pike"],
    ["// object", "start_time", "roxen.pike: int start_time;"],
    ["// function", "roxenp", 'roxenloader.pike: add_constant("roxenp", lambda() { return roxen; });'],
    ["// function", "start_time", "roxen.pike: int start_time;"],
    ["// task", "Task", "roxen.pike: class Task { }"],
  ])("%s %s", async (marker, name, expected) => {
    expect(await click(marker, name)).toBe(`server/base_server/${expected}`);
  });

  test("a module below etc/modules", async () => {
    expect(await click("// module", "Type")).toBe("server/etc/modules/RXML.pmod/module.pmod: class Type { }");
  });
  test("a macro two headers away", async () => {
    expect(await click("// macro", "NOCACHE")).toBe("server/etc/include/roxen.h: #define NOCACHE() 1");
  });
  // The loader registers its rm as `r_rm` only, and throttler.pike's destruct is
  // visible to nobody else: both are Pike's own, which have a page (ADR 0064).
  test.each([["// builtin", "rm"], ["// c code", "destruct"]])(
    "%s is Pike's own", async (marker, name) => { expect(await click(marker, name)).toEndWith(`/${name}.md`); });
  // prototypes.pike's protected class is visible to nobody else.
  test.each([["// protected", "Hidden"], ["// key", "not_query"]])(
    "%s answers nothing", async (marker, name) => { expect(await click(marker, name)).toBeNull(); });
  test("references on a name the loader gives a value in place are the same from a use and from the call", async () => {
    const server = await createTestServer({ rootUri: pathToFileURL(root).href });
    try {
      const files = ["server/modules/test.pike", "server/base_server/roxenloader.pike"];
      const answers: string[][] = [];
      for (const file of files) {
        const uri = pathToFileURL(join(root, file)).href;
        const text = readFileSync(join(root, file), "utf8");
        server.openDoc(uri, text);
        const before = text.slice(0, text.indexOf("roxenp") + 2).split("\n");
        const position = { line: before.length - 1, character: before[before.length - 1].length };
        const listed = await server.client.sendRequest("textDocument/references", {
          textDocument: { uri }, position, context: { includeDeclaration: true },
        }) as Array<{ uri: string; range: { start: { line: number; character: number } } }>;
        answers.push(listed.map(({ uri: at, range: { start } }) => `${uriToPath(at).slice(root.length + 1)}:${start.line + 1}:${start.character + 1}`));
      }
      expect(answers[0]).toEqual(["server/base_server/roxenloader.pike:8:17", "server/modules/test.pike:10:3"]);
      expect(answers[1]).toEqual(answers[0]);
    } finally {
      await server.teardown();
    }
  });
  // add_constant("report_debug", report_debug) keeps its string: after a rename
  // Pike says "Undefined identifier" in every other file.
  test.each([
    ["server/modules/test.pike", "report_debug"], ["server/base_server/roxenloader.pike", "report_debug"],
    ["server/modules/test.pike", "werror"], ["server/base_server/roxenloader.pike", "roxen_perror"],
    ["server/modules/test.pike", "roxenp"], ["server/base_server/roxenloader.pike", "roxenp"],
  ])("a rename in %s of %s, which the loader registers, is refused", async (file, name) => {
    const server = await createTestServer({ rootUri: pathToFileURL(root).href });
    try {
      const uri = pathToFileURL(join(root, file)).href;
      const text = readFileSync(join(root, file), "utf8");
      server.openDoc(uri, text);
      const before = text.slice(0, text.indexOf(name) + 2).split("\n");
      const position = { line: before.length - 1, character: before[before.length - 1].length };
      for (const [method, more] of [["prepareRename", {}], ["rename", { newName: "zqRenamed" }]] as const) {
        // Not `expect(…).rejects`: it blocks the event loop the server runs on.
        const answer = await server.client.sendRequest(`textDocument/${method}`, { textDocument: { uri }, position, ...more })
          .catch((error: Error) => error.message);
        expect(answer).toContain(`"${name}" is registered with add_constant()`);
      }
    } finally {
      await server.teardown();
    }
  });
  test("a script that runs without the loader does not see its names", async () => {
    expect(await coldClick(root, "server/bin/tool.pike", "main", "report_debug")).toBeNull();
  });
});

describe.skipIf(roxenHome === null)("the loader's names in a real Roxen tree", () => {
  const server = join(roxenHome ?? "", "server");

  async function createIndex(): Promise<WorkspaceIndex> {
    await initParser();
    const index = await WorkspaceIndex.create(server, undefined, undefined, { mode: "auto" });
    index.setOnDemandIndexFn(async uri => {
      const { text } = decodeSource(readFileSync(uriToPath(uri)));
      return await index.upsertFile(uri, 1, parse(text, uri), text, ModificationSource.BackgroundIndex);
    });
    return index;
  }

  test("each is registered by Roxen and leads to a declaration", async () => {
    const ctx = (await createIndex()).resolutionCtx();
    const uri = pathToFileURL(join(server, "modules/filesystems/filesystem.pike")).href;
    const table = await liveSymbolTable(ctx, uri);
    const lost: string[] = [];
    for (const name of LOADER_GLOBAL_NAMES) {
      const target = table && await resolveGlobalName(ctx, table, uri, name);
      if (!target || !existsSync(uriToPath(target.uri))) lost.push(name);
    }
    expect(LOADER_GLOBAL_NAMES.length).toBeGreaterThan(80);
    expect(lost).toEqual([]);
  }, 60_000);

  test("each name Roxen registers is in the table, or left out for a reason", () => {
    const registered = new Set<string>();
    // The Windows starter and the modules that compile a user's code register for themselves.
    for (const directory of ["base_server", "etc"]) {
      for (const file of readdirSync(join(server, directory), { recursive: true, encoding: "utf8" })) {
        if (!/\.(pike|pmod)$/.test(file) || statSync(join(server, directory, file)).isDirectory()) continue;
        const { text } = decodeSource(readFileSync(join(server, directory, file)));
        for (const [, name] of text.matchAll(/^(?!\s*\/\/).*\badd_constant\s*\(\s*"([^"]+)"\s*,/gm)) registered.add(name);
      }
    }
    // `Roxen.set_locale` is a path, which Pike asks its master for.
    const names = [...registered].filter(name => !name.includes("."));
    const known = new Set([...LOADER_GLOBAL_NAMES, ...Object.keys(LOADER_LEFT_OUT)]);
    expect(names.length).toBeGreaterThan(100);
    expect(names.filter(name => !known.has(name))).toEqual([]);
    expect(Object.keys(LOADER_LEFT_OUT).filter(name => !registered.has(name))).toEqual([]);
  });

  test.each([
    ["modules/filesystems/filesystem.pike", "RequestID id", "RequestID", "base_server/prototypes.pike: class RequestID"],
    ["modules/filesystems/sqlfs.pike", "constant module_type", "MODULE_LOCATION", "etc/include/module_constants.h: "],
    ["base_server/read_config.pike", "fd->write", "write", "Stdio.pmod/module.pmod: int write ("],
  ])("%s %s", async (file, marker, name, expected) => {
    expect(await coldClick(server, file, marker, name)).toContain(expected);
  }, 60_000);
});
