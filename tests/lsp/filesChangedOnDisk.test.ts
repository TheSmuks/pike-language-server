/**
 * A file that changes outside the editor is read again, by the files that
 * include it too (#285, #251, #248, #247).
 *
 * Each test asks where `shared` is declared, before and after the change. The
 * header gets lines in front, so an old answer points at the wrong line.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { everyCapability } from "../helpers/clientCapabilities";
import { poll, startStdioServer, type StdioServer } from "../helpers/stdioClient";

const HEADER = "int shared(int a) { return a; }\n";
const CREATED = 1, CHANGED = 2, DELETED = 3;

interface Session {
  server: StdioServer;
  uri(file: string): string;
  write(file: string, text: string): void;
  open(file: string, text: string): void;
  edit(file: string, version: number, text: string): Promise<void>;
  changedOnDisk(...events: [file: string, type: number][]): Promise<void>;
  /** "file:line" of the declaration of `shared`, as the call in `file` has it. */
  declaration(file: string, line: number): Promise<string | null>;
  hover(file: string, line: number): Promise<string>;
}

let stop: (() => Promise<void>) | undefined;
afterEach(async () => { await stop?.(); stop = undefined; });

async function start(files: Record<string, string>): Promise<Session> {
  const folder = mkdtempSync(join(tmpdir(), "changed-on-disk-"));
  const uri = (file: string): string => pathToFileURL(join(folder, file)).href;
  const write = (file: string, text: string): void => {
    mkdirSync(dirname(join(folder, file)), { recursive: true });
    writeFileSync(join(folder, file), text);
  };
  for (const [file, text] of Object.entries(files)) write(file, text);
  const server = await startStdioServer({
    initialize: {
      capabilities: everyCapability(), workspaceFolders: [{ uri: pathToFileURL(folder).href, name: "w" }],
      initializationOptions: { diagnosticMode: "off" },
    },
  });
  stop = async () => { await server.stop(); rmSync(folder, { recursive: true, force: true }); };
  const place = (file: string, line: number) => ({ textDocument: { uri: uri(file) }, position: { line, character: 22 } });
  return {
    server, uri, write,
    open: (file, text) => server.open(uri(file), text),
    edit: (file, version, text) => server.client.sendNotification("textDocument/didChange", {
      textDocument: { uri: uri(file), version }, contentChanges: [{ text }],
    }),
    changedOnDisk: (...events) => server.client.sendNotification("workspace/didChangeWatchedFiles", {
      changes: events.map(([file, type]) => ({ uri: uri(file), type })),
    }),
    declaration: async (file, line) => {
      const answer = await server.client.sendRequest<any>("textDocument/definition", place(file, line)).catch(() => null);
      const [found] = [answer].flat();
      return found ? `${found.uri.slice(uri("").length + 1)}:${found.range.start.line + 1}` : null;
    },
    hover: async (file, line) =>
      (await server.client.sendRequest<any>("textDocument/hover", place(file, line)))?.contents.value ?? "",
  };
}

/** `ask` until it gives `wanted`; the last answer when it never does. */
async function settled(ask: () => Promise<string | null>, wanted: string): Promise<string | null> {
  let last: string | null = null;
  await poll(async () => (last = await ask()) === wanted ? true : null, 3_000).catch(() => {});
  return last;
}

const user = (include: string): string => `#include "${include}"\nint main() { return   shared(1); }\n`;

describe("a header that changes on disk", () => {
  test("is watched, whatever its extension", async () => {
    const { server } = await start({});
    const { params } = await server.message(({ method, params: { registrations } }) =>
      method === "client/registerCapability" && registrations[0].method === "workspace/didChangeWatchedFiles");
    const patterns = params.registrations.flatMap(({ registerOptions }: any) => registerOptions.watchers)
      .map(({ globPattern }: any) => globPattern);
    expect(patterns.sort()).toEqual(["**/*.h", "**/*.inc", "**/*.pike", "**/*.pmod"]);
  });

  test.each(["defs.h", "defs.inc"])("%s has its new positions", async (header) => {
    const session = await start({ [header]: HEADER });
    session.open("user.pike", user(header));
    expect(await settled(() => session.declaration("user.pike", 1), `${header}:1`)).toBe(`${header}:1`);
    session.write(header, `\n\n${HEADER}`);
    await session.changedOnDisk([header, CHANGED]);
    expect(await settled(() => session.declaration("user.pike", 1), `${header}:3`)).toBe(`${header}:3`);
    expect(await session.hover("user.pike", 1)).toContain("int shared(int a)");
  });

  test("reaches a file that includes it through another header", async () => {
    const session = await start({ "a.h": HEADER, "b.h": '#include "a.h"\n' });
    session.open("user.pike", user("b.h"));
    expect(await settled(() => session.declaration("user.pike", 1), "a.h:1")).toBe("a.h:1");
    session.write("a.h", `\n\n${HEADER}`);
    await session.changedOnDisk(["a.h", CHANGED]);
    expect(await settled(() => session.declaration("user.pike", 1), "a.h:3")).toBe("a.h:3");
  });

  test("reaches its includers after it was opened and closed (#248)", async () => {
    const session = await start({ "a.h": HEADER });
    session.open("user.pike", user("a.h"));
    expect(await settled(() => session.declaration("user.pike", 1), "a.h:1")).toBe("a.h:1");
    session.open("a.h", HEADER);
    await session.declaration("a.h", 0);
    await session.server.client.sendNotification("textDocument/didClose", { textDocument: { uri: session.uri("a.h") } });
    session.write("a.h", `\n\n\n${HEADER}`);
    await session.changedOnDisk(["a.h", CHANGED]);
    expect(await settled(() => session.declaration("user.pike", 1), "a.h:4")).toBe("a.h:4");
    expect(await session.hover("user.pike", 1)).toContain("int shared(int a)");
  });

  test("is found when it is created after the line that includes it (#247)", async () => {
    const session = await start({ "a.h": HEADER });
    session.open("user.pike", user("a.h"));
    expect(await settled(() => session.declaration("user.pike", 1), "a.h:1")).toBe("a.h:1");
    await session.edit("user.pike", 2, user("o.h"));
    expect(await session.declaration("user.pike", 1)).toBeNull();
    session.write("o.h", `\n${HEADER}`);
    await session.changedOnDisk(["o.h", CREATED]);
    expect(await settled(() => session.declaration("user.pike", 1), "o.h:2")).toBe("o.h:2");
  });

  test("is gone when it is deleted, and back when it returns", async () => {
    const session = await start({ "a.h": HEADER });
    session.open("user.pike", user("a.h"));
    expect(await settled(() => session.declaration("user.pike", 1), "a.h:1")).toBe("a.h:1");
    rmSync(Bun.fileURLToPath(session.uri("a.h")));
    await session.changedOnDisk(["a.h", DELETED]);
    expect(await settled(() => session.declaration("user.pike", 1).then((found) => found ?? "none"), "none")).toBe("none");
    session.write("a.h", `\n${HEADER}`);
    await session.changedOnDisk(["a.h", CREATED]);
    expect(await settled(() => session.declaration("user.pike", 1), "a.h:2")).toBe("a.h:2");
  });
});

test("an edit in an open header reaches the end of a chain of includes (#251)", async () => {
  const session = await start({ "a.h": HEADER, "b.h": '#include "a.h"\n' });
  session.open("a.h", HEADER);
  session.open("b.h", '#include "a.h"\n');
  session.open("user.pike", user("b.h"));
  expect(await settled(() => session.declaration("user.pike", 1), "a.h:1")).toBe("a.h:1");
  // The files opened last are still being wired to each other, which reads them all again.
  await Bun.sleep(500);
  await session.edit("a.h", 2, `\n\n${HEADER}`);
  expect(await settled(() => session.declaration("user.pike", 1), "a.h:3")).toBe("a.h:3");
});

describe("a rename in the editor", () => {
  test("is announced for every file the server reads, and for module folders", async () => {
    const { server } = await start({});
    const filters = server.result.capabilities.workspace?.fileOperations?.didRename?.filters ?? [];
    expect(filters.map(({ pattern }) => `${pattern.matches} ${pattern.glob}`).sort()).toEqual([
      "file **/*.h", "file **/*.inc", "file **/*.pike", "file **/*.pmod", "folder **/*.pmod",
    ]);
  });

  test("of a header leads its new includers to the new name", async () => {
    const session = await start({ "a.h": HEADER });
    session.open("user.pike", user("a.h"));
    expect(await settled(() => session.declaration("user.pike", 1), "a.h:1")).toBe("a.h:1");
    renameSync(Bun.fileURLToPath(session.uri("a.h")), Bun.fileURLToPath(session.uri("o.h")));
    await session.edit("user.pike", 2, user("o.h"));
    await session.server.client.sendNotification("workspace/didRenameFiles", {
      files: [{ oldUri: session.uri("a.h"), newUri: session.uri("o.h") }],
    });
    expect(await settled(() => session.declaration("user.pike", 1), "o.h:1")).toBe("o.h:1");
  });

  test("of a module folder forgets the files under the old name", async () => {
    const session = await start({ "Old.pmod/Inner.pmod": HEADER, "main.pike": "int main() { return 0; }\n" });
    const names = async (): Promise<string | null> => JSON.stringify(
      (await session.server.client.sendRequest<any[]>("workspace/symbol", { query: "shared" }))
        .map(({ location }) => location.uri.slice(session.uri("").length + 1)));
    session.open("main.pike", "int main() { return 0; }\n");
    expect(await settled(names, '["Old.pmod/Inner.pmod"]')).toBe('["Old.pmod/Inner.pmod"]');
    renameSync(Bun.fileURLToPath(session.uri("Old.pmod")), Bun.fileURLToPath(session.uri("New.pmod")));
    await session.server.client.sendNotification("workspace/didRenameFiles", {
      files: [{ oldUri: session.uri("Old.pmod"), newUri: session.uri("New.pmod") }],
    });
    expect(await settled(names, '["New.pmod/Inner.pmod"]')).toBe('["New.pmod/Inner.pmod"]');
  });
});
