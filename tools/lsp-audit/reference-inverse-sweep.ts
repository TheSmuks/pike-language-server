#!/usr/bin/env bun
/**
 * Every use that Go to Definition takes to a declaration must be in that
 * declaration's Find References.
 *
 * Needs neither Pike nor snapshots: the server is checked against itself. It
 * asks for the definition of every identifier, groups the uses by the
 * declaration they lead to, and asks each declaration for its references.
 *
 * Left out, because no reference list can answer for them: targets outside the
 * workspace, whole files, and targets with another name than the use (`this`,
 * and what add_constant() registers under a name of its own).
 *
 * Usage: bun tools/lsp-audit/reference-inverse-sweep.ts [--root dir] [--server server.mjs]
 *          [--sample N] [--uses file.json] [--missing out.tsv] [--write-known file.json]
 *
 * `--sample N` checks N declarations: every k-th of those with a use, in the
 * order of the first use, so the same tree gives the same sample. `--uses`
 * keeps what definition answered: written when missing, else read, to compare
 * two builds on the same uses.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { flag, openSession, type AuditSession, type Location } from "./audit-session";
import { writeKnownFailures, type Failures } from "./known-failures";
import { derivePositions, lexicalIdentifiers } from "./positions";
import { initParser } from "../../server/src/parser";

/** A declaration, as `file:line:column` with 1-based numbers, and its uses. */
export type UsesByDeclaration = Record<string, string[]>;

export interface InverseSweep {
  declarations: number;
  uses: number;
  declarationsAffected: number;
  /** Missing uses by the text around them. */
  shapes: Record<string, number>;
  /** `use -> declaration` to the line the use is on. */
  missing: Failures;
}

interface Place { file: string; line: number; character: number }

function placeOf(key: string): Place {
  const [, file, line, column] = /^(.*):(\d+):(\d+)$/.exec(key) ?? [];
  if (!file) throw new Error(`not a place: ${key}`);
  return { file, line: Number(line) - 1, character: Number(column) - 1 };
}

function keyOf(session: AuditSession, { uri, range: { start } }: Location): string | null {
  const file = session.fileOf(uri);
  return file === null ? null : `${file}:${start.line + 1}:${start.character + 1}`;
}

/** Ask for the definition of every identifier outside comments and strings. */
export async function collectUses(session: AuditSession): Promise<UsesByDeclaration> {
  const uses: UsesByDeclaration = {};
  for (const [file, text] of session.texts) {
    const names = [...new Set(lexicalIdentifiers(text))];
    const positions = derivePositions(text, names, Number.MAX_SAFE_INTEGER)
      .sort((a, b) => a.line - b.line || a.character - b.character);
    for (const { line, character, symbol } of positions) {
      const target = await session.request("textDocument/definition", file, { position: { line, character } }) as
        Location | Location[] | null;
      // On a declaration's own name, definition answers the list of its uses.
      if (target === null || Array.isArray(target)) continue;
      const use = `${file}:${line + 1}:${character + 1}`;
      const key = keyOf(session, target);
      if (key === null || key === use) continue;
      const { start } = target.range;
      const targetLine = session.texts.get(placeOf(key).file)?.split("\n")[start.line] ?? "";
      if (!targetLine.startsWith(symbol, start.character)) continue;
      (uses[key] ??= []).push(use);
    }
  }
  return uses;
}

export function sampleOf(uses: UsesByDeclaration, count: number): UsesByDeclaration {
  const all = Object.entries(uses);
  const step = Math.max(1, Math.floor(all.length / count));
  return Object.fromEntries(all.filter((_, index) => index % step === 0).slice(0, count));
}

/** How a use is written, from the text before and after it. */
function shapeOf(line: string, character: number): string {
  const before = line.slice(0, character);
  if (/->\??\s*$/.test(before)) return "x->member";
  if (/::\s*$/.test(before)) return "A::member";
  if (/^\w+\s*::/.test(line.slice(character))) return "A:: qualifier";
  if (/[\w)]\s*\.\s*$/.test(before)) return "Module.member";
  if (/(^|[^\w.])\.\s*$/.test(before)) return ".Module";
  return /\binherit\b[^;]*$/.test(before) ? "inherit clause" : "bare name";
}

export async function runInverseSweep(session: AuditSession, uses: UsesByDeclaration): Promise<InverseSweep> {
  const sweep: InverseSweep = { declarations: 0, uses: 0, declarationsAffected: 0, shapes: {}, missing: {} };
  for (const [declaration, places] of Object.entries(uses)) {
    const { file, line, character } = placeOf(declaration);
    const answer = await session.request("textDocument/references", file, {
      position: { line, character }, context: { includeDeclaration: true },
    }) as Location[] | null;
    const listed = new Set((answer ?? []).map(location => keyOf(session, location)));
    const missing = places.filter(place => !listed.has(place));
    sweep.declarations++;
    sweep.uses += places.length;
    if (missing.length > 0) sweep.declarationsAffected++;
    for (const place of missing) {
      const use = placeOf(place);
      const text = session.texts.get(use.file)?.split("\n")[use.line] ?? "";
      const shape = `${use.file === file ? "same-file" : "cross-file"} ${shapeOf(text, use.character)}`;
      sweep.shapes[shape] = (sweep.shapes[shape] ?? 0) + 1;
      sweep.missing[`${place} -> ${declaration}`] = text.trim();
    }
  }
  return sweep;
}

async function main(): Promise<void> {
  const root = resolve(flag("root") ?? join(import.meta.dir, "../../corpus/files"));
  const kept = flag("uses");
  const sample = Number(flag("sample") ?? Number.MAX_SAFE_INTEGER);
  await initParser();
  const start = performance.now();
  const session = await openSession(root, flag("server"));
  try {
    const uses = kept && existsSync(kept)
      ? JSON.parse(readFileSync(kept, "utf8")) as UsesByDeclaration : await collectUses(session);
    if (kept && !existsSync(kept)) writeFileSync(kept, JSON.stringify(uses));
    const asked = performance.now();
    const { missing, ...counts } = await runInverseSweep(session, sampleOf(uses, sample));
    console.log(JSON.stringify({
      ...counts, missing: Object.keys(missing).length,
      definitionMs: Math.round(asked - start), referencesMs: Math.round(performance.now() - asked),
    }, null, 1));
    const out = flag("missing");
    if (out) writeFileSync(out, Object.entries(missing).map(row => `${row.join("\t")}\n`).join(""));
    const known = flag("write-known");
    if (known) writeKnownFailures(known, { missing });
  } finally {
    await session.close();
  }
}

if (import.meta.main) {
  await main();
  process.exit(0);
}
