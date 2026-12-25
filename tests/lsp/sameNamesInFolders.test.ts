/**
 * Two workspace folders with files of the same name, one folder in the other,
 * and one that is a link: each file is judged, and each name renamed, as Pike
 * has it with the paths of the file's own folder first (ADR 0062). The renames
 * of whole workspaces are in tests/fixtures/rename/folders-*, for the sweeps.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { poll } from "../helpers/stdioClient";
import { pikeRuns, placeOf, textOf, uriOf } from "../helpers/twoFolders";
import { createTestServer, type TestServer } from "./helpers";

let root = "";
let server: TestServer | undefined;
afterEach(async () => {
  await server?.teardown();
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

function write(files: Record<string, string>): void {
  root = realpathSync(mkdtempSync(join(tmpdir(), "same-names-")));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
}

const paths = (...folders: string[]): string[] => folders.map((folder) => join(root, folder));

/** A session with these folders, and what it says of a file once it has opened and compiled it. */
async function start(folders: string[]): Promise<{ open(file: string): Promise<string[]> }> {
  const started = await createTestServer({ workspaceFolders: paths(...folders), initializationOptions: { diagnosticDebounceMs: 1 } });
  server = started;
  const published = new Map<string, string[][]>();
  started.client.onNotification("textDocument/publishDiagnostics", ({ uri, diagnostics }: { uri: string; diagnostics: { message: string }[] }) => {
    published.set(uri, [...published.get(uri) ?? [], diagnostics.map(({ message }) => message)]);
  });
  return {
    open: async (file) => {
      const uri = started.openDoc(uriOf(root, file), textOf(root, file));
      // First what the parser says, then what the compiler does.
      return await poll(() => (published.get(uri)?.length ?? 0) >= 2 ? published.get(uri)?.at(-1) ?? null : null, 15_000);
    },
  };
}

describe.skipIf(!pikeAvailable)("a file is compiled with its own folder first, whatever was compiled before it", () => {
  /** `Foo` is in `a` only, and takes what it is from a file that both folders have. */
  const VIA_MODULE = {
    "a/Util.pmod": "constant kind = 1;\n", "b/Util.pmod": 'constant kind = "b";\n', "a/Foo.pmod": "constant kind = Util.kind;\n",
  };
  const VIA_HEADER = {
    "a/conf.h": "#define KIND 1\n", "b/conf.h": '#define KIND "b"\n', "a/Foo.pmod": "#include <conf.h>\nconstant kind = KIND;\n",
  };
  const NUMBER = "int main() {\n  int i = Foo.kind;\n  return 0;\n}\n";
  const TEXT = "int main() {\n  string i = Foo.kind;\n  return 0;\n}\n";
  const PROGRAMS = { "a/right.pike": NUMBER, "a/wrong.pike": TEXT, "b/right.pike": TEXT, "b/wrong.pike": NUMBER };

  for (const [through, files] of Object.entries({ "a module": VIA_MODULE, "a header": VIA_HEADER })) {
    for (const folders of [["a", "b"], ["b", "a"]]) {
      for (const [first, second] of [["a", "b"], ["b", "a"]]) {
        test(`through ${through}, folders ${folders}, ${first} opened first`, async () => {
          write({ ...files, ...PROGRAMS });
          const { open } = await start(folders);
          // Back to the first folder at the end: its answers must not be the other's either.
          for (const file of [`${first}/right.pike`, `${second}/right.pike`, `${second}/wrong.pike`, `${first}/wrong.pike`]) {
            const [own, other] = file.startsWith("a/") ? paths("a", "b") : paths("b", "a");
            const isRight = pikeRuns([own, other], join(root, file)).status === 0;
            expect(isRight).toBe(file.endsWith("right.pike"));
            const messages = await open(file);
            expect({ file, isClean: !messages.some((message) => message.includes("Bad type in assignment")) }).toEqual({ file, isClean: isRight });
          }
        }, 60_000);
      }
    }
  }
});

describe.skipIf(!pikeAvailable)("a folder in another one", () => {
  for (const folders of [["outer/inner", "outer"], ["outer", "outer/inner"]]) {
    test(`its modules are not the outer folder's: folders ${folders}`, async () => {
      write({
        "outer/Util.pmod": "int only() { return 1; }\n", "outer/inner/Util.pmod": 'string only() { return "7"; }\n',
        "outer/main.pike": "int main() { return Util.only() - 1; }\n",
        "outer/inner/main.pike": "int main() { return sizeof(Util.only()) - 1; }\n",
      });
      const { open } = await start(folders);
      for (const [file, own, other] of [["outer/main.pike", "outer", "outer/inner"], ["outer/inner/main.pike", "outer/inner", "outer"]]) {
        expect(pikeRuns(paths(own, other), join(root, file)).status).toBe(0);
        expect({ file, messages: await open(file) }).toEqual({ file, messages: [] });
      }
    }, 60_000);
  }
});

/** The programs' output after the rename of `word` in a file, or the reason why there is none. */
async function renamed(file: string, word: string, uri = uriOf(root, file)): Promise<string | null> {
  const asked = server?.client.sendRequest("textDocument/rename", {
    textDocument: { uri }, position: placeOf(textOf(root, file), word), newName: "zz_new",
  }) as Promise<{ changes: Record<string, { range: { start: { line: number; character: number }; end: { character: number } } }[]> }>;
  const answer = await asked.catch((error: Error) => error.message);
  if (typeof answer === "string") return answer;
  for (const [changed, edits] of Object.entries(answer.changes)) {
    const path = fileURLToPath(changed);
    const lines = readFileSync(path, "utf8").split("\n");
    // From the end, so that the places before stay where they are.
    for (const { range: { start: { line, character }, end } } of [...edits].sort((a, b) => b.range.start.character - a.range.start.character)) {
      lines[line] = `${lines[line].slice(0, character)}zz_new${lines[line].slice(end.character)}`;
    }
    writeFileSync(path, lines.join("\n"));
  }
  return null;
}

describe.skipIf(!pikeAvailable)("a workspace folder that is a link", () => {
  const PROGRAM = 'int main() {\n  write("%O %O\\n", Util.only(), Lib.lib_fn());\n  return 0;\n}\n';
  const FILES = {
    "real/Util.pmod": "int only() { return 7; }\nint again() { return only(); }\n",
    "real/Lib.pmod": "int lib_fn() { return 3; }\n", "real/main.pike": PROGRAM,
    "a/Lib.pmod": "int lib_fn() { return 3; }\n", "a/main.pike": PROGRAM,
  };
  for (const folders of [["a", "link"], ["link", "a"]]) {
    test(`folders ${folders}: a file is compiled with the folder that the link leads to first`, async () => {
      write({ "real/Util.pmod": "int only() { return 0; }\n", "a/Util.pmod": "string other() { return \"\"; }\n", "real/main.pike": "int main() { return Util.only(); }\n" });
      symlinkSync(join(root, "real"), join(root, "link"));
      expect(pikeRuns(paths("link", "a"), join(root, "link/main.pike")).status).toBe(0);
      expect(pikeRuns(paths("a", "link"), join(root, "link/main.pike")).status).not.toBe(0);
      const { open } = await start(folders);
      expect(await open("link/main.pike")).toEqual([]);
    }, 30_000);
    for (const [file, word] of [["link/main.pike", "only"], ["link/Util.pmod", "only"], ["a/main.pike", "only"], ["link/Lib.pmod", "lib_fn"], ["a/Lib.pmod", "lib_fn"]]) {
      test(`folders ${folders}: a rename of ${word} in ${file} edits every use`, async () => {
        write(FILES);
        symlinkSync(join(root, "real"), join(root, "link"));
        const { open } = await start(folders);
        await open(file);
        const run = (): string[] => [["a", "link"], ["link", "a"]].map(([own, other]) => pikeRuns(paths(own, other), join(root, own, "main.pike")).output);
        expect(run()).toEqual(["7 3\n", "7 3\n"]);
        expect(await renamed(file, word)).toBeNull();
        expect(run()).toEqual(["7 3\n", "7 3\n"]);
      }, 30_000);
    }
  }
});

describe.skipIf(!pikeAvailable)("a name that means another file for the programs of the other folder", () => {
  const box = (size: number): string => `class Box { int size = ${size}; }\n`;
  const PROGRAM = 'int main() { write("%O\\n", Foo.box()->size); return 0; }\n';

  for (const folders of [["a", "b"], ["b", "a"]]) {
    test(`is not renamed: folders ${folders}`, async () => {
      write({
        "a/Util.pmod": box(1), "b/Util.pmod": box(7), "a/Foo.pmod": "Util.Box box() { return Util.Box(); }\n",
        "a/main.pike": PROGRAM, "b/main.pike": PROGRAM,
      });
      // Pike's word on it: one line of Foo.pmod, two meanings.
      expect(pikeRuns(paths("a", "b"), join(root, "a/main.pike")).output).toBe("1\n");
      expect(pikeRuns(paths("b", "a"), join(root, "b/main.pike")).output).toBe("7\n");
      await start(folders);
      for (const file of ["a/Util.pmod", "b/Util.pmod", "a/main.pike", "b/main.pike"]) {
        server?.openDoc(uriOf(root, file), textOf(root, file));
        expect(await renamed(file, "size")).toBe(
          "Folders of the workspace have files of the same name: what a/Foo.pmod names is a/Util.pmod for programs in a, " +
          'and b/Util.pmod for programs in b. "size" can be the one or the other there, so nothing was changed. Rename one of these files first.');
      }
      // What does not depend on it still is.
      expect(await renamed("a/main.pike", "box")).toBeNull();
      expect(pikeRuns(paths("b", "a"), join(root, "b/main.pike")).output).toBe("7\n");
    }, 30_000);
  }

  test("is renamed in one of two projects that do not use each other", async () => {
    const files = Object.fromEntries([["a", 1], ["b", 7]].flatMap(([folder, size]) => [
      [`${folder}/Util.pmod`, box(Number(size))], [`${folder}/Foo.pmod`, "Util.Box box() { return Util.Box(); }\n"], [`${folder}/main.pike`, PROGRAM],
    ]));
    write(files);
    await start(["a", "b"]);
    server?.openDoc(uriOf(root, "a/main.pike"), PROGRAM);
    expect(await renamed("a/main.pike", "size")).toBeNull();
    expect(textOf(root, "a/Util.pmod")).toContain("zz_new");
    expect(textOf(root, "b/Util.pmod")).toBe(files["b/Util.pmod"]);
    expect(pikeRuns(paths("a", "b"), join(root, "a/main.pike")).output).toBe("1\n");
    expect(pikeRuns(paths("b", "a"), join(root, "b/main.pike")).output).toBe("7\n");
  }, 30_000);
});
