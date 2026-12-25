/**
 * What the list of folders decides besides finding names (#291, ADR 0062):
 * which cache a session starts from, where a relative path of the settings
 * leads, how many files a scan may read, whether Pike may run, which files are
 * Roxen's, and that a client with one folder or none notices nothing.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { getCachePath, migrateLegacyCache } from "../../server/src/features/cachePaths";
import { indexWorkspaceFiles } from "../../server/src/features/backgroundIndex";
import { WorkspaceIndex } from "../../server/src/features/workspaceIndex";
import { clearRoxenActivationCache, roxenOrigin } from "../../server/src/features/roxenActivation";
import { detectRoxenPaths } from "../../server/src/features/roxenDetection";
import {
  changedFolders, folderOf, initialFolders, ownFolderFirst, searchedFolders, shownPath, WORKSPACE_FOLDERS_MAX,
} from "../../server/src/util/workspaceFolders";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";
import { poll, startStdioServer, type StdioServer } from "../helpers/stdioClient";
import { runCheck } from "../helpers/runCheck";
import { fileOf, pikeRuns, textOf, twoFolders, uriOf } from "../helpers/twoFolders";
import { asWorkspaceFolder, createTestServer } from "./helpers";

let root: string;
beforeAll(() => {
  root = realpathSync(twoFolders());
  mkdirSync(join(root, "third"));
  writeFileSync(join(root, "third/Gamma.pmod"), "string gamma_greeting() { return \"g\"; }\n");
});
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

const folders = (...names: string[]): string[] => names.map((name) => join(root, name));

describe("the list", () => {
  const params = (given: object): Parameters<typeof initialFolders>[0] => ({ processId: null, rootUri: null, capabilities: {}, ...given });

  test("every folder on disk counts, in the client's order, and the deprecated names only without one", () => {
    const [ws, ws2] = folders("ws", "ws2");
    const workspaceFolders = [ws2, ws].map(asWorkspaceFolder);
    expect(initialFolders(params({ workspaceFolders, rootUri: pathToFileURL(ws).href }))).toEqual([ws2, ws]);
    expect(initialFolders(params({ workspaceFolders: [{ uri: "vscode-vfs://github/a/b", name: "b" }], rootUri: pathToFileURL(ws).href }))).toEqual([ws]);
    expect(initialFolders(params({ workspaceFolders: [], rootPath: ws }))).toEqual([ws]);
    expect(initialFolders(params({}))).toEqual([]);
  });

  // Windows has a path for a folder on another host.
  test.skipIf(process.platform === "win32")("a folder that has no path is left out with a line in the log, at the start and when it is added", async () => {
    const [ws] = folders("ws");
    const nowhere = ["file://host/share", "file:///a%2Fb", "vscode-vfs://github/a/b"].map((uri) => ({ uri, name: "x" }));
    for (const folder of nowhere) {
      expect(initialFolders(params({ workspaceFolders: [asWorkspaceFolder(ws), folder] }))).toEqual([ws]);
      expect(changedFolders([ws], { added: [folder], removed: [] })).toEqual([ws]);
    }
    const server = await startStdioServer({
      initialize: { workspaceFolders: [asWorkspaceFolder(ws), nowhere[0]], capabilities: { workspace: { workspaceFolders: true } } },
    });
    // The log leaves out the URI itself, as it does every path.
    const logged = (): number => server.notifications.filter(({ method }) => method === "pike/log")
      .flatMap(({ params: { lines } }) => lines as string[]).filter((line) => line.includes("left out")).length;
    expect(await server.client.sendRequest<object[]>("workspace/symbol", { query: "alpha_title" })).toHaveLength(1);
    await poll(() => logged() === 1 || null);
    void server.client.sendNotification("workspace/didChangeWorkspaceFolders", { event: { added: [nowhere[1]], removed: [] } });
    await poll(() => logged() === 2 || null);
    await server.stop();
  }, 30_000);

  test("a change keeps the order, and each folder is searched once and up to the limit", () => {
    const event = { added: [asWorkspaceFolder("/p/c")], removed: [asWorkspaceFolder("/p/a")] };
    expect(changedFolders(["/p/a", "/p/b"], event)).toEqual(["/p/b", "/p/c"]);
    // A client may write a folder with a slash at its end once and without it later.
    expect(changedFolders(["/p/a/", "/p/b"], event)).toEqual(["/p/b", "/p/c"]);
    expect(searchedFolders(["/p/a", "/p/a/", "/p/b/"])).toEqual(["/p/a", "/p/b"]);
    expect(searchedFolders([])).toEqual([""]);
    expect(searchedFolders(Array.from({ length: 50 }, (_, number) => `/p/${number}`))).toHaveLength(WORKSPACE_FOLDERS_MAX);
  });

  test("a file belongs to the innermost folder that holds it, not to one whose name begins alike", () => {
    expect(folderOf(["/x/ws", "/x/ws2"], "/x/ws2/a.pike")).toBe("/x/ws2");
    expect(folderOf(["/x/ws"], "/x/ws2/a.pike")).toBeUndefined();
    expect(folderOf(["/x", "/x/ws"], "/x/ws/a.pike")).toBe("/x/ws");
    expect(folderOf(["/x/ws", "/y"], "/x/ws/..a/b.pike")).toBe("/x/ws");
  });

  test("a folder that is a link holds the files where they are", () => {
    const link = join(root, "link");
    symlinkSync(join(root, "third"), link);
    const searched = searchedFolders([join(root, "ws"), link]);
    expect(searched).toEqual(folders("ws", "third"));
    for (const name of ["link", "third"]) expect(folderOf(searched, join(root, name, "Gamma.pmod"))).toBe(join(root, "third"));
    // Of a folder and a link to it, both open, one is left. One folder alone is as the client has it.
    expect(searchedFolders([join(root, "third"), link, join(root, "ws")])).toEqual(folders("third", "ws"));
    for (const twice of [[join(root, "third"), link], [link, join(root, "third")]]) expect(searchedFolders(twice)).toEqual(folders("third"));
    expect(searchedFolders([link])).toEqual([link]);
    // With and without the slash it is one folder, and has the cache directory of one.
    expect(searchedFolders([join(root, "third"), `${join(root, "third")}/`])).toEqual(folders("third"));
    rmSync(link);
  });

  test("paths in the file's own folder come first, the rest stays in order", () => {
    const paths = ["/x/ws", "/x/ws/lib", "/x/ws2", "/x/ws2/lib", "/usr/pike"];
    expect(ownFolderFirst(["/x/ws", "/x/ws2"], "/x/ws2/a.pike", paths)).toEqual(["/x/ws2", "/x/ws2/lib", "/x/ws", "/x/ws/lib", "/usr/pike"]);
    expect(ownFolderFirst(["/x/ws", "/x/ws2"], "/elsewhere/a.pike", paths)).toBe(paths);
    expect(ownFolderFirst("/x/ws", "/x/ws/a.pike", paths)).toBe(paths);
  });

  test("a message names the folder of a file when there are several", () => {
    expect(shownPath("/x/ws", "/x/ws/src/a.pike")).toBe("src/a.pike");
    expect(shownPath(["/x/ws", "/x/ws2"], "/x/ws2/src/a.pike")).toBe("ws2/src/a.pike");
    expect(shownPath("", "/x/a.pike")).toBe("/x/a.pike");
  });
});

describe("one folder or none is as before", () => {
  const one = (): string => join(root, "ws");
  const FORMS: [string, () => object, boolean][] = [
    ["workspaceFolders with one folder", () => ({ workspaceFolders: [one()] }), true],
    ["rootUri alone", () => ({ rootUri: pathToFileURL(one()).href }), true],
    ["neither", () => ({}), false],
  ];
  test.each(FORMS)("%s: the paths and the order are those of that folder, then Pike's", async (_, options, hasFolder) => {
    const server = await createTestServer(options());
    const { modulePaths, includePaths, programPaths, pikeHome } = server.server.index.pikePaths;
    for (const paths of [modulePaths, includePaths, programPaths]) {
      expect(paths[0]).toBe(hasFolder ? one() : "");
      expect(paths.filter((path) => path.startsWith(root))).toHaveLength(hasFolder ? 1 : 0);
      expect(paths.slice(1).every((path) => pikeHome !== "" && path.startsWith("/"))).toBe(true);
    }
    server.openDoc(uriOf(root, "ws2/Beta.pmod"), textOf(root, "ws2/Beta.pmod"));
    const found = await server.client.sendRequest<{ name: string }[]>("workspace/symbol", { query: "alpha_title" });
    expect(found).toHaveLength(hasFolder ? 1 : 0);
    // A file outside the folder is searched while it is open, and nothing beside it is.
    expect(await server.client.sendRequest<object[]>("workspace/symbol", { query: "beta_greeting" })).toHaveLength(1);
    expect(await server.client.sendRequest<object[]>("workspace/symbol", { query: "beta_title" })).toHaveLength(0);
    await server.teardown();
  });

  test("the cache of one folder is where every version so far has kept it", () => {
    const hash = createHash("sha256").update("/x/ws").digest("hex").slice(0, 16);
    expect(basename(getCachePath("/x/ws"))).toBe(`ws-${hash}`);
    expect(getCachePath(["/x/ws"])).toBe(getCachePath("/x/ws"));
  });
});

describe("the index cache", () => {
  test("each list of folders has its own, and so has each order", () => {
    const paths = [["/x/ws"], ["/x/ws2"], ["/x/ws", "/x/ws2"], ["/x/ws2", "/x/ws"], ["/x/ws,/x/ws2"]].map(getCachePath);
    expect(new Set(paths).size).toBe(paths.length);
  });

  test("an old cache inside a folder is taken over by that folder alone, not by a list with it", async () => {
    const base = mkdtempSync(join(tmpdir(), "folders-legacy-"));
    const old = join(base, "ws/.pike-lsp");
    mkdirSync(old, { recursive: true });
    await migrateLegacyCache([join(base, "ws"), join(base, "ws2")], join(base, "of-two"));
    expect([existsSync(old), existsSync(join(base, "of-two"))]).toEqual([true, false]);
    await migrateLegacyCache([join(base, "ws")], join(base, "of-one"));
    expect([existsSync(old), existsSync(join(base, "of-one"))]).toEqual([false, true]);
    rmSync(base, { recursive: true });
  });

  const session = async (cacheHome: string, names: string[]): Promise<{ log: string; found: number }> => {
    const server = await startStdioServer({ cacheHome, initialize: { workspaceFolders: folders(...names).map(asWorkspaceFolder) } });
    const loaded = (): string => server.notifications.filter(({ method }) => method === "pike/log")
      .flatMap(({ params }) => params.lines as string[]).filter((line) => /step 7e/.test(line)).join("\n");
    await poll(() => loaded() || null);
    const found = await server.client.sendRequest<object[]>("workspace/symbol", { query: "beta_" });
    await server.stop();
    return { log: loaded(), found: found.length };
  };
  test.each([[["ws", "ws2"], ["ws"]], [["ws"], ["ws", "ws2"]]])("folders %p leave nothing to a session with %p", async (first, second) => {
    const cacheHome = mkdtempSync(join(tmpdir(), "folders-cache-"));
    const cold = await session(cacheHome, first);
    expect(cold.log).toContain("no cache found");
    const other = await session(cacheHome, second);
    expect(other.log).toContain("no cache found");
    expect(other.found > 0).toBe(second.includes("ws2"));
    // The control: the same list starts from what it left.
    const again = await session(cacheHome, first);
    expect(again.log).toMatch(/restored [1-9]\d* stubs/);
    expect(again.found).toBe(cold.found);
  }, 30_000);
});

describe("settings and limits hold for all folders together", () => {
  test("a relative path is looked for in every folder", async () => {
    for (const name of ["ws", "ws2"]) {
      mkdirSync(join(root, name, "lib"));
      writeFileSync(join(root, name, "lib", `Lib_${name}.pmod`), `int lib_${name}() { return 1; }\n`);
    }
    const program = 'int main() { return Lib_ws.lib_ws() + Lib_ws2.lib_ws2(); }\n';
    const server = await createTestServer({ workspaceFolders: folders("ws", "ws2"), initializationOptions: { modulePaths: ["lib"] } });
    expect(server.server.index.pikePaths.modulePaths.slice(0, 4)).toEqual(folders("ws", "ws/lib", "ws2", "ws2/lib"));
    const uri = server.openDoc(uriOf(root, "ws2/uses_lib.pike"), program);
    for (const name of ["ws", "ws2"]) {
      const target = await server.client.sendRequest<{ uri: string }>("textDocument/definition",
        { textDocument: { uri }, position: { line: 0, character: program.indexOf(`lib_${name}()`) } });
      expect(target.uri).toBe(uriOf(root, `${name}/lib/Lib_${name}.pmod`));
    }
    await server.teardown();
    for (const name of ["ws", "ws2"]) rmSync(join(root, name, "lib"), { recursive: true });
  });

  /** The files that a full scan of these folders reads, below the root. */
  const scanned = async (workspaceRoot: string[], fullScanFileLimit: number, ignoreGlobs: string[] = []): Promise<string[]> => {
    const server = await createTestServer();
    const index = new WorkspaceIndex({ workspaceRoot });
    await indexWorkspaceFiles({ connection: server.server.connection, index, workspaceRoot, indexingMode: "full", fullScanFileLimit, ignoreGlobs });
    await server.teardown();
    return index.getAllUris().map((uri) => fileOf(root, uri));
  };

  test("a pattern of files to leave out is matched below each folder", async () => {
    const all = await scanned(folders("ws", "ws2"), 0);
    const [out, kept] = [["ws/Alpha.pmod", "ws2/Beta.pmod"], ["ws/use_beta.pike"]];
    expect(all).toEqual(expect.arrayContaining([...out, ...kept]));
    const rest = await scanned(folders("ws", "ws2"), 0, ["{Alpha,Beta}.pmod"]);
    expect(all.filter((file) => !rest.includes(file)).sort()).toEqual(out);
  });

  test("the limit of a full scan is on the files of all folders", async () => {
    const inFirst = await scanned(folders("ws"), 0);
    const limited = await scanned(folders("ws", "ws2"), inFirst.length + 1);
    expect(limited).toHaveLength(inFirst.length + 1);
    expect(limited.filter((file) => file.startsWith("ws2/"))).toHaveLength(1);
  });

  test("a file in two folders of the list counts once towards it", async () => {
    const all = await scanned([root], 0);
    expect(all.length).toBeGreaterThan(10);
    // The folder that comes twice is first, so its files would fill the list.
    expect((await scanned([...folders("ws2"), root], all.length)).sort()).toEqual(all.sort());
  });

  test("a folder in another one is searched once", async () => {
    const server = await createTestServer({ workspaceFolders: [root, ...folders("ws2")] });
    expect(await server.client.sendRequest<object[]>("workspace/symbol", { query: "beta_title" })).toHaveLength(1);
    await server.teardown();
  });
});

test.skipIf(!pikeAvailable)("an edit that is not saved counts for the compiler in every folder", async () => {
  const program = 'inherit Gamma;\nint main() { write(gamma_greeting()); return 0; }\n';
  const server = await createTestServer({ workspaceFolders: folders("ws", "third"), initializationOptions: { diagnosticDebounceMs: 1 } });
  const published: string[][] = [];
  const uri = uriOf(root, "ws/uses_gamma.pike");
  server.client.onNotification("textDocument/publishDiagnostics", (params: { uri: string; diagnostics: { message: string }[] }) => {
    if (params.uri === uri) published.push(params.diagnostics.map(({ message }) => message));
  });
  const module = server.openDoc(uriOf(root, "third/Gamma.pmod"), textOf(root, "third/Gamma.pmod"));
  server.openDoc(uri, program);
  await poll(() => published.length >= 2 ? true : null);
  expect(published.at(-1)).toEqual([]);
  void server.client.sendNotification("textDocument/didChange", {
    textDocument: { uri: module, version: 99 }, contentChanges: [{ text: "string gamma_other() { return \"g\"; }\n" }],
  });
  void server.client.sendNotification("textDocument/didChange", { textDocument: { uri, version: 100 }, contentChanges: [{ text: `// Edited.\n${program}` }] });
  await poll(() => (published.at(-1) ?? []).length > 0 ? true : null, 10_000);
  await server.teardown();
}, 15_000);

test.skipIf(!pikeAvailable)("the compiler takes a module of the file's own folder, as Go to Definition does", async () => {
  const [ws, ws2] = folders("ws", "ws2");
  const programs = [ws, ws2].map((own) => {
    const name = basename(own);
    writeFileSync(join(own, "Util.pmod"), `int util_of_${name}() { return 0; }\n`);
    writeFileSync(join(own, "uses_util.pike"), `int main() { return Util.util_of_${name}(); }\n`);
    return `${name}/uses_util.pike`;
  });
  // Pike with the other folder first finds the other module, so the order matters.
  for (const [program, own, other] of [[programs[0], ws, ws2], [programs[1], ws2, ws]]) {
    expect(pikeRuns([own, other], join(root, program))).toMatchObject({ status: 0 });
    expect(pikeRuns([other, own], join(root, program)).status).not.toBe(0);
  }
  const server = await createTestServer({ workspaceFolders: [ws, ws2], initializationOptions: { diagnosticDebounceMs: 1 } });
  const published = new Map<string, string[][]>();
  server.client.onNotification("textDocument/publishDiagnostics", ({ uri, diagnostics }: { uri: string; diagnostics: { message: string }[] }) => {
    published.set(uri, [...published.get(uri) ?? [], diagnostics.map(({ message }) => message)]);
  });
  const uris = programs.map((program) => server.openDoc(uriOf(root, program), textOf(root, program)));
  await poll(() => uris.every((uri) => (published.get(uri)?.length ?? 0) >= 2) ? true : null, 10_000);
  expect(uris.map((uri) => published.get(uri)?.at(-1))).toEqual([[], []]);
  await server.teardown();
  for (const own of [ws, ws2]) for (const file of ["Util.pmod", "uses_util.pike"]) rmSync(join(own, file));
}, 15_000);

test.skipIf(!pikeAvailable)("a relative path starts at the only folder too, for the compiler and wherever the server was started", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "folders-relative-")));
  mkdirSync(join(base, "ws/lib"), { recursive: true });
  writeFileSync(join(base, "ws/lib/InLib.pmod"), "int two() { return 2; }\n");
  writeFileSync(join(base, "ws/uses_lib.pike"), "int main() { return InLib.two() - 2; }\n");
  writeFileSync(join(base, "settings.json"), JSON.stringify({ "pike.languageServer.modulePaths": ["lib"] }));
  expect(pikeRuns([join(base, "ws")], join(base, "ws/uses_lib.pike")).status).not.toBe(0);
  expect(pikeRuns([join(base, "ws"), join(base, "ws/lib")], join(base, "ws/uses_lib.pike"))).toMatchObject({ status: 0 });
  for (const startedIn of [base, join(base, "ws")]) {
    const { status, stdout } = await runCheck(["--trust", "--settings", join(base, "settings.json"), "--root", join(base, "ws"), join(base, "ws")], startedIn);
    expect({ status, stdout }).toEqual({ status: 0, stdout: "" });
  }
  rmSync(base, { recursive: true });
}, 30_000);

describe("Pike runs for all folders or for none", () => {
  /** How often a session with two folders, that gets a third, starts Pike. */
  const starts = async (options: object): Promise<number> => {
    const scratch = mkdtempSync(join(tmpdir(), "folders-trust-"));
    const log = join(scratch, "starts.log");
    const wrapper = join(scratch, "pike");
    writeFileSync(wrapper, `#!/bin/sh\necho "$*" >> "${log}"\nexec "${PIKE_BINARY}" "$@"\n`);
    chmodSync(wrapper, 0o755);
    const server: StdioServer = await startStdioServer({ initialize: {
      workspaceFolders: folders("ws", "ws2").map(asWorkspaceFolder), capabilities: { workspace: { workspaceFolders: true } },
      initializationOptions: { pikeBinaryPath: wrapper, diagnosticDebounceMs: 1, ...options },
    } });
    const uri = uriOf(root, "ws/use_beta.pike");
    server.open(uri, textOf(root, "ws/use_beta.pike"));
    const checks = (): number => server.notifications.filter(({ method, params }) => method === "textDocument/publishDiagnostics" && params.uri === uri).length;
    await poll(() => checks() >= 2 ? true : null);
    const before = checks();
    void server.client.sendNotification("workspace/didChangeWorkspaceFolders", { event: { added: [asWorkspaceFolder(join(root, "third"))], removed: [] } });
    expect(await server.client.sendRequest<object[]>("workspace/symbol", { query: "gamma_greeting" })).toHaveLength(1);
    await poll(() => checks() >= before + 2 ? true : null);
    await server.stop();
    const count = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0;
    rmSync(scratch, { recursive: true });
    return count;
  };

  test("with trust \"syntaxOnly\" it never starts, also when a folder is added", async () => {
    expect(await starts({ trust: "syntaxOnly" })).toBe(0);
  }, 30_000);
  test.skipIf(!pikeAvailable)("the control: otherwise it does", async () => {
    expect(await starts({})).toBeGreaterThan(1);
  }, 30_000);
});

describe("Roxen code in one folder", () => {
  const MARKED = "#include <module.h>\ninherit \"module\";\nconstant module_type = MODULE_LOCATION;\n";
  const origin = async (files: Record<string, string>, file: string, resolved: string | null = null): Promise<string> => {
    const base = mkdtempSync(join(tmpdir(), "folders-roxen-"));
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(base, path)), { recursive: true });
      writeFileSync(join(base, path), text);
    }
    clearRoxenActivationCache();
    try {
      return await roxenOrigin(join(base, file), null, {
        mode: "auto", roxenHome: null, workspaceRoot: [join(base, "ws"), join(base, "ws2")],
        resolveInherit: async () => resolved && pathToFileURL(join(base, resolved)).href,
      });
    } finally {
      rmSync(base, { recursive: true });
    }
  };

  test("the installation is found through any folder", async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "folders-roxen-home-")));
    const home = join(base, "roxen");
    for (const file of ["server/base_server/roxen.pike", "server/etc/include/module.h"]) {
      mkdirSync(dirname(join(home, file)), { recursive: true });
      writeFileSync(join(home, file), "");
    }
    for (const name of ["ws", "ws2"]) mkdirSync(join(base, name));
    writeFileSync(join(base, "ws2/pike.json"), JSON.stringify({ roxen: "../roxen" }));
    const found = async (...workspace: string[]): Promise<[string | undefined, string]> => {
      const { paths, source } = await detectRoxenPaths(workspace.map((name) => join(base, name)), { discoveryRoots: [] });
      return [paths?.roxenHome, source];
    };
    expect(await found("ws")).toEqual([undefined, "absent"]);
    expect(await found("ws", "ws2")).toEqual([home, "pike_json"]);
    expect(await found("ws", "roxen/server/base_server")).toEqual([home, "workspace_ancestor"]);
    rmSync(base, { recursive: true });
  });

  for (const [marked, other] of [["ws2", "ws"], ["ws", "ws2"]]) {
    test(`in ${marked} says nothing about ${other}`, async () => {
      const files = { "above.pike": MARKED, [`${marked}/tag.pike`]: MARKED, [`${marked}/lib/near.pike`]: "int a;\n", [`${other}/lib/plain.pike`]: "int b;\n" };
      expect(await origin(files, `${marked}/tag.pike`)).toBe("own");
      expect(await origin(files, `${marked}/lib/near.pike`)).toBe("neighbour");
      expect(await origin(files, `${other}/lib/plain.pike`)).toBe("plain");
    });

    // Pike inherits it, as twoFolders.test.ts shows for another name, so the file compiles.
    test(`a module.pike of the project's own in ${marked} is what a file in ${other} inherits`, async () => {
      const files = { [`${marked}/module.pike`]: "int plain;\n", [`${other}/child.pike`]: 'inherit "module";\n' };
      expect(await origin(files, `${other}/child.pike`, `${marked}/module.pike`)).toBe("plain");
      expect(await origin(files, `${other}/child.pike`)).toBe("own");
    });
  }
});
