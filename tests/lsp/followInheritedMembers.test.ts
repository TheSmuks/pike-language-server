/**
 * Regression: following an inherit, and a member that came through it, when the
 * inherit names a class that only another inherit or import makes visible.
 *
 * `inherit "lib.pike"; inherit Frame; … who()` answered nothing for `who`, and
 * `inherit parent::Frame;` answered its own line.
 *
 * Method: each case is a whole program. When `pike` is installed the test runs
 * it and checks that it prints `prints`, so the expected target is the one Pike
 * binds; then it asks for the definition at the `¦` mark. Every function returns
 * a string naming the class it is written in, which ties the two together.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { createTestServer, waitForFileEntry, type TestServer } from "./helpers";
import { pikeAvailable } from "../helpers/pikeAvailable";

interface Location { uri: string; range: { start: { line: number; character: number } } }
interface Case { source: string; prints: string; file: string; line: number }

const LIBRARY: Record<string, string> = {
  "DirLib.pmod/Base.pike": `string hello() { return "Base"; }\n`,
  "lib.pike": `class Frame { string who() { return "lib.Frame"; } }
class Outer { class Inner { string who() { return "Outer.Inner"; } } }
`,
  "mid.pike": `inherit "lib.pike";\n`,
  "chain.pike": `class A0 { string deep() { return "A0"; } }
class A1 { inherit A0; }
class A2 { inherit A1; }
`,
  "Foo.pike": `string who() { return "Foo.pike"; }\n`,
  "I1.pmod": `string who() { return "I1"; }\n`,
  "I2.pmod": `string who() { return "I2"; }\n`,
  "pa.pike": `string who() { return "pa"; }\n`,
  "pb.pike": `string who() { return "pb"; }\n`,
};

const main = (expression: string): string => `int main() { write(${expression}); return 0; }\n`;

const CASES: Record<string, Case> = {
  "a member of a program found through an import": {
    source: `import DirLib;\ninherit Base;\n${main("¦hello()")}`,
    prints: "Base", file: "DirLib.pmod/Base.pike", line: 0,
  },
  "a member of a class found through another inherit": {
    source: `inherit "lib.pike";\ninherit Frame;\n${main("¦who()")}`,
    prints: "lib.Frame", file: "lib.pike", line: 0,
  },
  "a class two files away": {
    source: `inherit "mid.pike";\nclass Kid { inherit ¦Frame; }\n${main("Kid()->who()")}`,
    prints: "lib.Frame", file: "lib.pike", line: 0,
  },
  "a class named through its parent": {
    source: `inherit "lib.pike" : parent;\nclass Frame { inherit ¦parent::Frame; }\n${main("Frame()->who()")}`,
    prints: "lib.Frame", file: "lib.pike", line: 0,
  },
  "a member of a class named through its parent": {
    source: `inherit "lib.pike" : parent;\nclass Frame { inherit parent::Frame; string go() { return ¦who(); } }\n${main("Frame()->go()")}`,
    prints: "lib.Frame", file: "lib.pike", line: 0,
  },
  "a class nested in the class the outer one inherits": {
    source: `inherit "lib.pike";\nclass Kid {\n  inherit Outer;\n  class Inner { inherit ¦Outer::Inner; }\n}\n${main("Kid()->Inner()->who()")}`,
    prints: "Outer.Inner", file: "lib.pike", line: 1,
  },
  "a class named with global::": {
    source: `class Frame { string who() { return "global"; } }\nclass Kid { class Frame { inherit ¦global::Frame; } }\n${main("Kid()->Frame()->who()")}`,
    prints: "global", file: "main.pike", line: 0,
  },
  "a member three classes up inside one other file": {
    source: `inherit "chain.pike";\nclass Kid { inherit A2; string go() { return ¦deep(); } }\n${main("Kid()->go()")}`,
    prints: "A0", file: "chain.pike", line: 0,
  },
  "a class in scope rather than a file of the same name": {
    source: `class Foo { string who() { return "local"; } }\ninherit Foo;\n${main("¦who()")}`,
    prints: "local", file: "main.pike", line: 0,
  },
  "the last of two inherited classes": {
    source: `class A { string who() { return "A"; } }\nclass B { string who() { return "B"; } }\nclass Kid { inherit A; inherit B; string go() { return ¦who(); } }\n${main("Kid()->go()")}`,
    prints: "B", file: "main.pike", line: 1,
  },
  "past a private member of the last inherited class": {
    source: `class A { string who() { return "A"; } }\nclass B { private string who() { return "B"; } }\nclass Kid { inherit A; inherit B; string go() { return ¦who(); } }\n${main("Kid()->go()")}`,
    prints: "A", file: "main.pike", line: 0,
  },
  "the last of two inherited files": {
    source: `inherit "pa.pike";\ninherit "pb.pike";\n${main("¦who()")}`,
    prints: "pb", file: "pb.pike", line: 0,
  },
  "an inherit of the inner class before one of the outer": {
    source: `inherit "pb.pike";\nclass Kid { inherit "pa.pike"; string go() { return ¦who(); } }\n${main("Kid()->go()")}`,
    prints: "pa", file: "pa.pike", line: 0,
  },
  "the last of two imports": {
    source: `import I1;\nimport I2;\n${main("¦who()")}`,
    prints: "I2", file: "I2.pmod", line: 0,
  },
  "an inherit before an import": {
    source: `class Kid { inherit "pa.pike"; import I2; string go() { return ¦who(); } }\n${main("Kid()->go()")}`,
    prints: "pa", file: "pa.pike", line: 0,
  },
};

/** Write a source with its `¦` mark removed and return where the mark was. */
function unmark(marked: string): { source: string; line: number; character: number } {
  const before = marked.slice(0, marked.indexOf("¦"));
  const line = before.split("\n").length - 1;
  return { source: marked.replace("¦", ""), line, character: before.length - before.lastIndexOf("\n") - 1 };
}

function writeTree(root: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
}

describe("following an inherit reaches", () => {
  let server: TestServer;
  let root: string;
  const dirs = Object.keys(CASES).map((_, index) => `case${index}`);

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "pike-follow-inherit-"));
    Object.values(CASES).forEach((c, index) =>
      writeTree(join(root, dirs[index]), { ...LIBRARY, "main.pike": unmark(c.source).source }));
    server = await createTestServer({ rootUri: pathToFileURL(root).href });
  });

  afterAll(async () => {
    await server.teardown();
    rmSync(root, { recursive: true, force: true });
  });

  Object.entries(CASES).forEach(([name, c], index) => {
    test(name, async () => {
      const { source, line, character } = unmark(c.source);
      const dir = join(root, dirs[index]);
      const uri = pathToFileURL(join(dir, "main.pike")).href;
      server.openDoc(uri, source);
      await waitForFileEntry(server, [uri], 60000);
      const answer = await server.client.sendRequest("textDocument/definition", {
        textDocument: { uri }, position: { line, character },
      }) as Location | Location[] | null;
      const target = Array.isArray(answer) ? answer[0] : answer;
      expect(target?.uri).toBe(pathToFileURL(join(dir, c.file)).href);
      expect(target?.range.start.line).toBe(c.line);
    });
  });

  describe.skipIf(!pikeAvailable)("as Pike runs it", () => {
    Object.entries(CASES).forEach(([name, c], index) => {
      test(name, () => {
        const run = spawnSync("pike", ["-M.", "main.pike"], { cwd: join(root, dirs[index]), encoding: "utf8" });
        expect(run.stdout).toBe(c.prints);
      });
    });
  });
});

describe("following an inherit of a class Roxen's loader makes global", () => {
  let server: TestServer;
  let root: string;
  const MODULE = `inherit "module";\nclass Mine { inherit User; string go() { return name(); } }\nclass Port { inherit Protocol; }\n`;
  const uri = (name: string): string => pathToFileURL(join(root, "server", name)).href;

  beforeAll(async () => {
    // The loader adds these with add_constant() at server start, so plain Pike
    // cannot run this; the files mirror where Roxen 6.1 declares each class.
    root = mkdtempSync(join(tmpdir(), "pike-follow-roxen-"));
    writeTree(root, {
      "server/etc/include/module.h": "",
      "server/etc/include/version.h": `constant roxen_ver = "6.1";\nconstant roxen_build = "248";\n`,
      "server/etc/modules/Roxen.pmod": "",
      "server/base_server/module.pike": "",
      "server/base_server/roxenloader.pike": "",
      "server/base_server/prototypes.pike": `class Protocol { }\nclass User { string name() { return "user"; } }\n`,
      "server/base_server/roxen.pike": `// The real one.\n\nclass Protocol { }\n`,
      "server/modules/mine.pike": MODULE,
    });
    server = await createTestServer({ rootUri: pathToFileURL(root).href });
    server.openDoc(uri("modules/mine.pike"), MODULE);
    await waitForFileEntry(server, [uri("modules/mine.pike")], 60000);
  });

  afterAll(async () => {
    await server.teardown();
    rmSync(root, { recursive: true, force: true });
  });

  async function define(line: number, word: string): Promise<[string | undefined, number | undefined]> {
    const character = MODULE.split("\n")[line].indexOf(word);
    const target = await server.client.sendRequest("textDocument/definition", {
      textDocument: { uri: uri("modules/mine.pike") }, position: { line, character },
    }) as Location | null;
    return [target?.uri, target?.range.start.line];
  }

  test("a prototype", async () => {
    expect(await define(1, "User")).toEqual([uri("base_server/prototypes.pike"), 1]);
  });
  test("a member of a prototype", async () => {
    expect(await define(1, "name()")).toEqual([uri("base_server/prototypes.pike"), 1]);
  });
  test("a class roxen.pike adds over the prototype", async () => {
    expect(await define(2, "Protocol")).toEqual([uri("base_server/roxen.pike"), 2]);
  });
});
