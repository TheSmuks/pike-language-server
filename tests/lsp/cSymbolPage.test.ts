/** What the page of a C symbol says about versions and lines it does not know, and that the index holds together (ADR 0064). */

import { expect, test } from "bun:test";
import { cSymbols, cSymbolsAutodoc } from "../../server/src/bundledData";
import { nearestVersion, renderPage, splitDescription } from "../../server/src/features/cSymbolPage";
import { findCSymbolPath, loadCSymbol, type CSymbol } from "../../server/src/features/cSymbols";

const BLOB = "https://github.com/pikelang/Pike/blob";
const symbol = (positions: Record<string, [string, number | null]>, path = "Gmp.fac"): CSymbol => ({
  path, kind: "function", signature: "object fac(int x)", documentation: "The factorial.",
  positions: new Map(Object.entries(positions).map(([version, [file, line]]) => [version, { file, line }])),
});
const page = (of: CSymbol, version: string | null, holder: CSymbol | null = null) => renderPage({ symbol: of, holder, description: "```pike\nobject fac(int x)\n```\n\nThe factorial.", version });
const links = (text: string) => [...text.matchAll(/<(https:\S+)>/g)].map(([, url]) => url);

const BOTH = symbol({ "8.0.1116": ["src/gmp.c", 10], "8.0.1956": ["src/gmp.c", 12] });

test("a release of the index: its file and line", () => {
  expect(links(page(BOTH, "8.0.1956"))).toEqual([`${BLOB}/v8.0.1956/src/gmp.c#L12`]);
});

test("another release: its file without a line, and the line of the nearest", () => {
  const text = page(BOTH, "8.0.1900");
  expect(links(text)).toEqual([`${BLOB}/v8.0.1900/src/gmp.c`, `${BLOB}/v8.0.1956/src/gmp.c#L12`]);
  expect(text).toContain("The line in Pike 8.0.1900 is not known.");
});

test("no known release, a line nobody knows, a file nobody knows", () => {
  expect(page(BOTH, null)).toContain("The version of the installed Pike is not known.");
  const noLine = page(symbol({ "8.0.1116": ["src/gmp.c", null] }), "8.0.1116");
  expect(noLine).toContain("The line is not known.");
  expect(links(noLine)).toEqual([`${BLOB}/v8.0.1116/src/gmp.c`]);
  const noFile = page(symbol({}), "8.0.1116", symbol({ "8.0.1116": ["src/module.c", 3] }, "Gmp"));
  expect(noFile).toContain("It is not known which file of Pike's source declares `Gmp.fac`.\n\nIts module, `Gmp`:");
  expect(links(noFile)).toEqual([`${BLOB}/v8.0.1116/src/module.c#L3`]);
});

test("the nearest release is one of the same series, and the newest when there is none", () => {
  const versions = ["7.8.866", "8.0.1116", "8.0.1956"];
  expect(["8.0.1200", "8.0.1900", "8.0.2000", "7.8.1", "9.0.1", null].map(version => nearestVersion(versions, version)))
    .toEqual(["8.0.1116", "8.0.1956", "8.0.1956", "7.8.866", "8.0.1956", "8.0.1956"]);
});

test("the page has the code of hover, and its text or else that of the C source", () => {
  expect(splitDescription("```pike\nint a()\nint a(int b)\n```\n\nText.\n\n```pike\na();\n```")).toEqual(["```pike\nint a()\nint a(int b)\n```", "Text.\n\n```pike\na();\n```"]);
  const text = renderPage({ symbol: BOTH, holder: null, description: "```pike\nmpz fac(int x)\n```\n\nFrom hover.", version: "8.0.1116" });
  expect(text).toStartWith("# Gmp.fac\n\n```pike\nmpz fac(int x)\n```\n");
  expect(text).toContain("## Documentation\n\nFrom hover.\n");
  expect(text).not.toContain("The factorial.");
  const bare = renderPage({ symbol: BOTH, holder: null, description: "```pike\nmpz fac(int x)\n```", version: "8.0.1116" });
  expect(bare).toContain("## Documentation\n\nThe factorial.\n");
});

test("the index names existing files, and every alias and parent leads somewhere", async () => {
  const index = await cSymbols();
  const documentation = await cSymbolsAutodoc();
  const problems: string[] = [];
  let count = 0;
  for (const [holder, names] of Object.entries(index.symbols)) {
    for (const [name, [, , ...places]] of Object.entries(names)) {
      count++;
      if (places.length !== index.versions.length) problems.push(`${holder}.${name}: ${places.length} places`);
      for (const place of places) if (place?.length && !index.files[place[0]]?.startsWith("src/")) problems.push(`${holder}.${name}: file ${place[0]}`);
    }
  }
  expect(count).toBeGreaterThan(6000);
  for (const [alias, path] of Object.entries(index.aliases)) if (!findCSymbolPath(index, path)) problems.push(`alias ${alias} of ${path}`);
  for (const [path, same] of Object.entries(documentation)) {
    if (typeof same !== "string" && typeof documentation[same[0]] !== "string") problems.push(`documentation of ${path} is that of ${same[0]}`);
  }
  expect(problems).toEqual([]);
});

test("a circle of inherited classes ends", () => {
  const index = { versions: [], files: [], symbols: {}, aliases: {}, inherits: { A: ["B"], B: ["A"] } };
  expect(findCSymbolPath(index, "A.x")).toBeNull();
});

test("a name of Object.prototype is no symbol", async () => {
  expect(await loadCSymbol("constructor")).toBeNull();
  expect(await loadCSymbol("Gmp.toString")).toBeNull();
});
