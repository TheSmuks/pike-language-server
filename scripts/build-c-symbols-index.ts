#!/usr/bin/env bun
/**
 * Build the index of what Pike implements in C (ADR 0064): where the sources
 * of each release declare a symbol, its signature and its documentation.
 *
 *   git clone --depth 1 --branch v8.0.1956 https://github.com/pikelang/Pike.git <dir>
 *   bun scripts/build-c-symbols-index.ts 8.0.1956=<pike binary>=<dir> [<version>=<pike>=<dir> …]
 *
 * Give every release the index is to know, all in one run and the oldest first.
 * The result is committed, as server/src/data/c-symbols.json and
 * c-symbols-autodoc.json: users have neither the sources nor a reason to run this.
 *
 * A line is recorded only when the name is on it in that release's sources.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CSymbolEntry, CSymbolPlace, CSymbolsDocumentation, CSymbolsIndex } from "../server/src/features/cSymbols";
import { versionSymbols, type CSymbol, type VersionSymbols } from "./c-symbols/version";

const DATA = join(import.meta.dir, "../server/src/data");

function parseReleases(args: string[]): { version: string; pike: string; source: string }[] {
  const releases = args.map(arg => {
    const [version, pike, source] = arg.split("=");
    if (!/^\d+\.\d+\.\d+$/.test(version ?? "") || !pike || !source) throw new Error(`expected <version>=<pike>=<source directory>, got ${arg}`);
    return { version, pike, source };
  });
  if (releases.length === 0) throw new Error("name at least one release: <version>=<pike>=<source directory>");
  return releases;
}

/** Entries are sorted, so that the file changes only where the symbols do. */
function sorted<T>(entries: Iterable<[string, T]>): [string, T][] {
  return [...entries].sort(([a], [b]) => a < b ? -1 : 1);
}

function merge(versions: string[], found: VersionSymbols[]): { index: CSymbolsIndex; documentation: CSymbolsDocumentation } {
  const files = [...new Set(found.flatMap(({ symbols }) => [...symbols.values()].flatMap(({ file }) => file ?? [])))].sort();
  const placeOf = (symbol: CSymbol | undefined): CSymbolPlace | null => {
    if (!symbol) return null;
    if (!symbol.file) return [];
    return symbol.line ? [files.indexOf(symbol.file), symbol.line] : [files.indexOf(symbol.file)];
  };
  const index: CSymbolsIndex = { versions, files, symbols: {}, aliases: {}, inherits: {} };
  const documentation: CSymbolsDocumentation = {};
  const firstWith = new Map<string, string>();
  // The newest release that has a symbol says what it is.
  const newest = new Map<string, CSymbol>(found.flatMap(({ symbols }) => [...symbols]));
  for (const [path, symbol] of sorted(newest)) {
    const cut = path.lastIndexOf(".");
    const holder = path.slice(0, Math.max(0, cut));
    const implied = symbol.kind === "class" || symbol.kind === "module";
    const entry: CSymbolEntry = [symbol.kind, implied ? "" : symbol.signature, ...found.map(({ symbols }) => placeOf(symbols.get(path)))];
    (index.symbols[holder] ??= {})[path.slice(cut + 1)] = entry;
    if (!symbol.markdown) continue;
    const first = firstWith.get(symbol.markdown);
    documentation[path] = first ? [first] : symbol.markdown;
    if (!first) firstWith.set(symbol.markdown, path);
  }
  index.aliases = Object.fromEntries(sorted(new Map(found.flatMap(({ aliases }) => [...aliases]))).filter(([path]) => !newest.has(path)));
  index.inherits = Object.fromEntries(sorted(new Map(found.flatMap(({ inherits }) => [...inherits]))));
  return { index, documentation };
}

const releases = parseReleases(process.argv.slice(2));
const found: VersionSymbols[] = [];
for (const { version, pike, source } of releases) {
  const symbols = await versionSymbols(pike, source);
  const { missing } = symbols;
  console.log(`${version}: ${symbols.symbols.size} symbols, ${missing.file.length} without a file, ${missing.line.length} with a file and no line`);
  found.push(symbols);
}
const { index, documentation } = merge(releases.map(({ version }) => version), found);
for (const [name, value] of Object.entries({ "c-symbols.json": index, "c-symbols-autodoc.json": documentation })) {
  const text = `${JSON.stringify(value)}\n`;
  writeFileSync(join(DATA, name), text);
  console.log(`${name}: ${text.length} characters`);
}
