#!/usr/bin/env bun
/**
 * Go to Definition on symbols that Pike implements in C.
 *
 * The sample comes from Pike: scripts/c-symbols/names.pike lists what each
 * module holds whose position (`Program.defined`, `Function.defined`) is not in
 * a Pike source, or that has none, as the global functions do. Every name is
 * put into a small program, and Pike has to compile it. Of each module and kind the
 * names with the lowest hash are taken, so that nobody chooses and the same
 * Pike gives the same sample.
 *
 * For each name the server is asked for hover and definition. The page must be
 * a read-only file in the cache directory, with the signature of hover.
 *
 * `--sources <clone of pikelang/Pike>` checks the links too: the clone must be
 * at the tag of the installed version, and the file at the line of the link
 * must declare the name. `--before` only counts the answers, for a server
 * without the pages.
 *
 * Usage: bun tools/lsp-audit/c-symbols-sweep.ts [--sources dir] [--before] [--size N] [--out file.json]
 */

import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { splitPath } from "../../server/src/features/cSymbols";
import { createTestServer, type TestServer } from "../../tests/lsp/helpers";
import { PIKE_BINARY } from "../../tests/helpers/pikeAvailable";
import { flag } from "./audit-session";

const ROOT = join(import.meta.dir, "../..");
const NAMES = join(ROOT, "scripts/c-symbols/names.pike");
const SAMPLE_SIZE = 50;
/** Modules written in C, and `efuns`, the global functions. All are part of a Pike without extra libraries. */
const HOLDERS = ["efuns", "_Stdio", "Gmp", "Image", "Nettle", "_system", "Parser", "__builtin", "_Charset", "Pipe", "HTTPAccept"];

export type SampleKind = "module" | "class" | "function" | "constant" | "member" | "operator";
export interface Sample {
  path: string;
  kind: SampleKind;
  /** Where Pike says it is defined. Empty for a global function. */
  defined: string;
  text: string;
  /** Where the name is in `text`, which is one line. */
  character: number;
}
export interface CheckedSample extends Sample {
  hover: string | null;
  page: string | null;
  url: string | null;
  problems: string[];
}
export interface CSymbolsSweep { version: string; answered: number; withoutLine: number; samples: CheckedSample[] }

interface Described {
  classes: Record<string, { defined: string; members: [name: string, type: string][] }>;
  paths: Record<string, string>;
  names: { path: string; kind: "module" | "function" | "constant"; defined: string }[];
}

const run = promisify(execFile);

function sampleOf(path: string, kind: SampleKind, defined: string, receiver?: string): Sample {
  const name = splitPath(path)[1];
  const before = receiver ? `mixed probe(${receiver} value) { return value->` : `mixed probe = ${path.slice(0, path.length - name.length)}`;
  return { path, kind, defined, text: `${before}${name};${receiver ? " }" : ""}\n`, character: before.length };
}

/** Every name of the module, or of the global functions, that Pike says is not written in Pike. */
async function candidates(holder: string): Promise<Sample[]> {
  const { stdout } = await run(PIKE_BINARY, [NAMES, holder], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const { classes, paths, names } = JSON.parse(stdout) as Described;
  const found = names.map(({ path, kind, defined }) => sampleOf(path, path.startsWith("`") ? "operator" : kind, defined));
  const isInC = (path: string): boolean => path === holder || names.some(name => name.path === path);
  for (const [path, key] of Object.entries(paths)) {
    // A class that a module written in Pike passes on has a declaration there.
    if (!isInC(splitPath(path)[0])) continue;
    const { defined, members } = classes[key];
    found.push(sampleOf(path, "class", defined));
    for (const [name] of members) found.push(sampleOf(`${path}.${name}`, "member", defined, path));
  }
  return found.filter(({ defined }) => !/\.(?:pike|pmod)/.test(defined));
}

const hashOf = ({ path }: Sample): string => createHash("sha256").update(path).digest("hex");

function compiled(samples: Sample[]): Sample[] {
  const answer = JSON.parse(execFileSync(PIKE_BINARY, [join(import.meta.dir, "c-symbols-sample.pike")], {
    input: JSON.stringify(samples.map(({ text }) => text)), encoding: "utf8", stdio: ["pipe", "pipe", "ignore"],
  })) as number[];
  return samples.filter((_, index) => answer[index] === 1);
}

/** One of each module and kind in turn, until there are enough. */
export async function takeSample(size: number): Promise<Sample[]> {
  const all = (await Promise.all(HOLDERS.map(candidates))).map(list => list.sort((a, b) => hashOf(a) < hashOf(b) ? -1 : 1));
  const groups = all.flatMap((list) => {
    const kinds = [...new Set(list.map(({ kind }) => kind))].sort();
    // A name Pike refuses, for example a protected one, is no sample. Bounded: some are refused, not most.
    return kinds.map(kind => compiled(list.filter(sample => sample.kind === kind).slice(0, size)));
  });
  const taken: Sample[] = [];
  for (let round = 0; round < size && taken.length < size; round++) {
    taken.push(...groups.flatMap(group => group[round] ?? []).slice(0, size - taken.length));
  }
  return taken;
}

function codeOf(markdown: string | null): string | null {
  return /```pike\n([\s\S]*?)\n```/.exec(markdown ?? "")?.[1] ?? null;
}

/** What is wrong with the page, given what hover shows. */
function pageProblems(page: string, uri: string, hover: string | null): string[] {
  const problems: string[] = [];
  const signature = codeOf(hover);
  if (signature === null) problems.push("hover shows no signature");
  else if (codeOf(page) !== signature) problems.push(`the page shows ${codeOf(page)}, hover ${signature}`);
  if (!codeOf(page)) problems.push("the page has no signature");
  if (!/\/pike-lsp\/c-symbols\/[^/]+\/[^/]+\.md$/.test(uri)) problems.push(`the page is at ${uri}`);
  if ((statSync(fileURLToPath(uri)).mode & 0o222) !== 0) problems.push("the page can be written to");
  return problems;
}

/**
 * What is wrong with a link, judged by the sources alone and not by the index:
 * the line has to have the name, in a comment of AutoDoc or in a string or
 * word that a macro registers. `werror` is the `write` of an object.
 */
export function linkProblems(url: string, { path, kind }: Pick<Sample, "path" | "kind">, sources: string): string[] {
  const [, version, file, line] = /\/blob\/v([\d.]+)\/(src\/[^#]+?)(?:#L(\d+))?$/.exec(url) ?? [];
  if (!version) return [`not a link to a file of a release: ${url}`];
  const tag = execFileSync("git", ["-C", sources, "describe", "--tags", "--exact-match"], { encoding: "utf8" }).trim();
  if (tag !== `v${version}`) return [`the link is to v${version}, the sources are ${tag}`];
  let text: string;
  try {
    text = readFileSync(join(sources, file), "latin1");
  } catch { return [`no such file in ${tag}: ${file}`]; }
  const name = splitPath(path)[1];
  const names = path === "werror" ? [name, "write"] : [name];
  const place = line ? text.split("\n")[Number(line) - 1] ?? "" : text;
  if (kind === "module" && /PIKE_MODULE_INIT/.test(place)) return [];
  const declares = names.some((candidate) => {
    const escaped = candidate.replace(/[^\w]/g, "\\$&");
    return new RegExp(`"${escaped}"|(?:\\*[*!]|PIKE(?:FUN|CLASS|VAR|_NAME)).*(?<![\\w\`])${escaped}(?!\\w)`).test(place);
  });
  // Pike's build puts the names of an errno list and of an error class together.
  if (place.trim() === name || file.endsWith("errors.h") && /^DECLARE_(?:PURE_)?ERROR/.test(place) && place.includes(name.replace(/Error$/, ""))) return [];
  return declares ? [] : [`${file}${line ? `:${line}` : ""} does not declare ${name}: ${line ? place.trim().slice(0, 80) : ""}`];
}

async function check(server: TestServer, sample: Sample, index: number, options: SweepOptions): Promise<CheckedSample> {
  const uri = server.openDoc(`file:///c-symbols/sample-${index}.pike`, sample.text);
  const at = { textDocument: { uri }, position: { line: 0, character: sample.character + 1 } };
  const shown = await server.client.sendRequest("textDocument/hover", at) as { contents: { value: string } } | null;
  const answer = await server.client.sendRequest("textDocument/definition", at) as { uri: string } | null;
  const hover = shown?.contents.value ?? null;
  if (!answer || !answer.uri || options.isBefore) {
    return { ...sample, hover, page: answer?.uri ?? null, url: null, problems: answer?.uri ? [] : ["no answer"] };
  }
  if (!answer.uri.endsWith(".md")) return { ...sample, hover, page: answer.uri, url: null, problems: [`answers with ${answer.uri}`] };
  const page = readFileSync(fileURLToPath(answer.uri), "utf8");
  const url = /<(https:\S+)>/.exec(page)?.[1] ?? null;
  const problems = pageProblems(page, answer.uri, hover);
  if (!url) problems.push("the page has no link");
  else if (options.sources) problems.push(...linkProblems(url, sample, options.sources));
  return { ...sample, hover, page: answer.uri, url, problems };
}

export interface SweepOptions { sources?: string; isBefore?: boolean; size?: number }

export async function sweepCSymbols(options: SweepOptions = {}): Promise<CSymbolsSweep> {
  const samples = await takeSample(options.size ?? SAMPLE_SIZE);
  const server = await createTestServer();
  try {
    const checked: CheckedSample[] = [];
    for (const [index, sample] of samples.entries()) checked.push(await check(server, sample, index, options));
    const version = /release (\d+)/.exec(execFileSync(PIKE_BINARY, ["-e", "write(version())"], { encoding: "utf8" }))?.[1] ?? "";
    return {
      version, samples: checked,
      answered: checked.filter(({ page }) => page !== null).length,
      withoutLine: checked.filter(({ url }) => url !== null && !url.includes("#L")).length,
    };
  } finally {
    await server.teardown();
  }
}

if (import.meta.main) {
  // The pages of a sweep are not for the user's own cache.
  const cache = process.env.XDG_CACHE_HOME = mkdtempSync(join(tmpdir(), "c-symbols-sweep-"));
  process.on("exit", () => { rmSync(cache, { recursive: true, force: true }); });
  const sweep = await sweepCSymbols({ sources: flag("sources"), isBefore: process.argv.includes("--before"), size: Number(flag("size")) || undefined });
  for (const { path, kind, hover, url, problems } of sweep.samples) {
    console.log(`${problems.length === 0 ? "ok  " : "FAIL"} ${kind.padEnd(8)} ${path}  ${url?.replace(/^.*\/blob\//, "") ?? "-"}${hover ? "" : "  (hover shows nothing)"}`);
    for (const problem of problems) console.log(`       ${problem}`);
  }
  const good = sweep.samples.filter(({ problems }) => problems.length === 0).length;
  console.log(`\nPike build ${sweep.version}: ${sweep.answered} of ${sweep.samples.length} answered, ${good} without a problem, ${sweep.withoutLine} link the file without a line`);
  const out = flag("out");
  if (out) writeFileSync(out, `${JSON.stringify(sweep, null, 1)}\n`);
  if (good < sweep.samples.length) process.exitCode = 1;
  process.exit();
}
