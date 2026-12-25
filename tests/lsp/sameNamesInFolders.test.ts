/**
 * Two workspace folders with files of the same name, one folder in the other,
 * and one that is a link: each file is judged, and each name renamed, as Pike
 * has it with the paths of the file's own folder first (ADR 0062). The renames
 * of whole workspaces are in tests/fixtures/rename/folders-*, for the sweeps.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pikeAvailable } from "../helpers/pikeAvailable";
import { poll } from "../helpers/stdioClient";
import { pikeRuns, textOf, uriOf } from "../helpers/twoFolders";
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
