/**
 * What Pike implements in C, and where its sources declare it (ADR 0064).
 *
 * The index is a file beside the server, built by
 * scripts/build-c-symbols-index.ts. It is read for a request and not kept.
 */

import { cSymbols, cSymbolsAutodoc } from "../bundledData";

export type CSymbolKind = "module" | "class" | "function" | "constant" | "variable";
/** An index into `files`, and the line where it is known. Empty when not even the file is. */
export type CSymbolPlace = [file: number, line: number] | [file: number] | [];
/** One place for each of the index's versions, null where that version does not have the symbol. */
export type CSymbolEntry = [kind: CSymbolKind, signature: string, ...places: (CSymbolPlace | null)[]];

export interface CSymbolsIndex {
  /** Pike releases, the oldest first. */
  versions: string[];
  files: string[];
  /** By what holds the symbol ("" for global functions and modules), then by its name. */
  symbols: Record<string, Record<string, CSymbolEntry>>;
  /** From another path of a symbol to the one it has in `symbols`. */
  aliases: Record<string, string>;
  /** From a class or module to the C classes whose members it has too. */
  inherits: Record<string, string[]>;
}

/** Documentation by path. A list has the path that has the same documentation. */
export type CSymbolsDocumentation = Record<string, string | [sameAs: string]>;

export interface CSymbolPosition { file: string; line: number | null }

export interface CSymbol {
  path: string;
  kind: CSymbolKind;
  /** Empty for a class or module: its path says it all. */
  signature: string;
  documentation: string;
  /** By version of Pike, those where it is known at least in which file. */
  positions: Map<string, CSymbolPosition>;
}

/** Aliases and inherited classes that are followed for one name. */
const STEPS_MAX = 8;

function own<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** The name of an operator can have dots: `` `[..] ``. */
export function splitPath(path: string): [holder: string, name: string] {
  const operator = path.indexOf("`");
  const cut = operator < 0 ? path.lastIndexOf(".") : operator - 1;
  return cut < 0 ? ["", path] : [path.slice(0, cut), path.slice(cut + 1)];
}

/** `_Stdio.Fd.read` is `Stdio.Fd.read` when `_Stdio.Fd` is `Stdio.Fd`. */
function withKnownHolder(index: CSymbolsIndex, path: string): string {
  // Bounded: `end` moves to the front of the path.
  for (let end = path.length; end > 0; end = path.lastIndexOf(".", end - 1)) {
    const known = own(index.aliases, path.slice(0, end));
    if (known) return known + path.slice(end);
  }
  return path;
}

/** By another name of the symbol or its class, or through a class that is inherited. */
export function findCSymbolPath(index: CSymbolsIndex, path: string, step = 0): string | null {
  if (step > STEPS_MAX) return null;
  const known = withKnownHolder(index, path);
  const [holder, name] = splitPath(known);
  if (own(own(index.symbols, holder) ?? {}, name)) return known;
  for (const parent of own(index.inherits, holder) ?? []) {
    const inherited = findCSymbolPath(index, `${parent}.${name}`, step + 1);
    if (inherited) return inherited;
  }
  return null;
}

/** The path the index has for `path`, or null when Pike does not implement it in C. */
export async function findCSymbol(path: string): Promise<string | null> {
  return findCSymbolPath(await cSymbols(), path);
}

/** The symbol `path` names, or null when Pike does not implement it in C. */
export async function loadCSymbol(path: string): Promise<CSymbol | null> {
  const index = await cSymbols();
  const known = findCSymbolPath(index, path);
  if (!known) return null;
  const [holder, name] = splitPath(known);
  const [kind, signature, ...places] = index.symbols[holder][name];
  // Bounded by the versions of the index.
  const positions = new Map<string, CSymbolPosition>();
  for (const [at, version] of index.versions.entries()) {
    const [file, line] = places[at] ?? [];
    if (file !== undefined) positions.set(version, { file: index.files[file], line: line ?? null });
  }
  return { path: known, kind, signature, documentation: await documentationOf(known), positions };
}

async function documentationOf(path: string): Promise<string> {
  const documentation = await cSymbolsAutodoc();
  const found = own(documentation, path) ?? "";
  if (typeof found === "string") return found;
  const same = own(documentation, found[0]);
  return typeof same === "string" ? same : "";
}
