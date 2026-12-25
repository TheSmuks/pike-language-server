/**
 * Runs seeds, several servers at a time, and turns what breaks into findings:
 * one per distinct failure, with the shortest script that still shows it.
 */

import { readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { pikeFiles } from "../lsp-audit/definition-judge";
import { decodeSource } from "../../server/src/util/sourceDecoder";
import type { Answers } from "./answers";
import { makeScript, type Script } from "./edits";
import { freshAnswers, isSameFailure, minimise, runScript, type Limits, type Scene } from "./run";
import { InvariantBroken, type Failure, type FailureKind, type ServerOptions } from "./server";
import knownFailures from "./known-failures.json";

/** A failure that has an issue. The seed and the file reproduce it. */
export interface KnownFailure {
  issue: string;
  kind: FailureKind;
  where: string;
  /** Text the detail contains, when the place alone does not name the defect. */
  detail?: string;
  /** It is only a log entry and changes no answer: the run goes on after it. */
  harmless?: boolean;
  seed: number;
  file: string;
}

export interface Finding {
  seed: number;
  file: string;
  failure: Failure;
  script: Script;
  known?: KnownFailure;
  /** How many seeds ended this way. */
  count: number;
}

export interface FuzzOptions {
  server: ServerOptions;
  limits: Limits;
  stepCount: number;
  minimiseRunsMax: number;
  onFinding?: (finding: Finding) => void;
}

const BESIDE_MAX = 2;
/** Shortening a script waits this long for a wrong answer to become right: it waits every time. */
const SHORTEN_STALE_MS_MAX = 2_000;

export function knownFailureFor(failure: Failure, list = knownFailures as KnownFailure[]): KnownFailure | undefined {
  return list.find(({ kind, where, detail = "" }) =>
    kind === failure.kind && failure.where.includes(where) && failure.detail.includes(detail));
}

export function describeFinding({ seed, file, failure, script, known, count }: Finding): string {
  return [
    `${known ? `KNOWN (${known.issue})` : "FAIL"}  ${failure.kind} in ${failure.where}, ${count} seed(s)`,
    `  seed ${seed}, file ${file}`,
    `  ${failure.detail.slice(0, 1500).replaceAll("\n", "\n  ")}`,
    `  replay: ${JSON.stringify({ file, script })}`,
  ].join("\n");
}

export class Fuzzer {
  /** Read once, up front: the source may be on a slow disk. */
  private readonly texts = new Map<string, string>();
  private readonly files: string[];
  private readonly fresh = new Map<string, Promise<Answers>>();
  private readonly slowest = new Map<string, number>();
  private readonly findings: Finding[] = [];

  private readonly options: FuzzOptions;

  /** Known failures that a run went on after. */
  readonly passedOver = new Set<string>();

  constructor(options: FuzzOptions) {
    const isHarmless = (failure: Failure) => {
      const known = knownFailureFor(failure);
      if (known?.harmless) this.passedOver.add(known.issue);
      return known?.harmless === true;
    };
    this.options = { ...options, server: { ...options.server, isHarmless } };
    const { root } = options.server;
    for (const path of pikeFiles(root)) this.texts.set(relative(root, path), decodeSource(readFileSync(path)).text);
    this.files = [...this.texts.keys()].sort();
    if (this.files.length === 0) throw new Error(`no Pike files in ${root}`);
  }

  fileFor(seed: number): string { return this.files[seed % this.files.length]; }

  scriptFor(seed: number): Script {
    return makeScript(seed, this.textOf(this.fileFor(seed)), this.options.stepCount);
  }

  private textOf(file: string): string {
    const text = this.texts.get(file);
    if (text === undefined) throw new Error(`no file ${file} in ${this.options.server.root}`);
    return text;
  }

  /** The file, and up to two that name it or that it names. */
  private sceneOf(file: string): Scene {
    const open = (name: string) =>
      ({ uri: pathToFileURL(join(this.options.server.root, name)).href, text: this.textOf(name) });
    const stem = (name: string) => basename(name).replace(/\.\w+$/, "").replaceAll("-", "[-_]");
    const names = (text: string, name: string) => new RegExp(`\\b${stem(name)}\\b`).test(text);
    const beside = this.files
      .filter(other => other !== file && (names(this.textOf(other), file) || names(this.textOf(file), other)))
      .slice(0, BESIDE_MAX);
    return { edited: open(file), beside: beside.map(open) };
  }

  private expectedFor(file: string): Promise<Answers> {
    let answers = this.fresh.get(file);
    if (!answers) {
      answers = freshAnswers(this.options.server, this.sceneOf(file), this.options.limits);
      this.fresh.set(file, answers);
    }
    return answers;
  }

  /** What a script breaks in a file, checked against a second fresh server when an answer differs. */
  async play(file: string, script: Script): Promise<Failure | null> {
    const { server, limits } = this.options;
    const scene = this.sceneOf(file);
    const failure = await runScript(server, scene, script, await this.expectedFor(file), limits, this.slowest);
    if (failure === null || !["stale-answer", "timeout"].includes(failure.kind)) return failure;
    // The judge can be wrong on a busy machine: ask another one, and give it longer.
    this.fresh.set(file, freshAnswers(server, scene, { ...limits, quietMs: limits.quietMs * 2 }));
    return runScript(server, scene, script, await this.expectedFor(file), limits, this.slowest);
  }

  /** What breaks before anything is edited: the fresh server itself fails on the file. */
  private async uneditedFailure(file: string): Promise<Failure | null> {
    try {
      await this.expectedFor(file);
      return null;
    } catch (error) {
      if (error instanceof InvariantBroken) return error.failure;
      throw error;
    }
  }

  async runSeed(seed: number): Promise<Failure | null> {
    const file = this.fileFor(seed);
    const unedited = await this.uneditedFailure(file);
    const script: Script = unedited ? { steps: [], undo: "steps" } : this.scriptFor(seed);
    const failure = unedited ?? await this.play(file, script);
    if (failure === null) return null;
    const known = knownFailureFor(failure);
    const same = this.findings.find(finding => known ? finding.known === known : isSameFailure(finding.failure, failure));
    if (same) {
      same.count++;
      return failure;
    }
    const finding: Finding = { seed, file, failure, script, known, count: 1 };
    this.findings.push(finding);
    if (!known && !unedited) await this.shorten(finding);
    this.options.onFinding?.(finding);
    return failure;
  }

  private async shorten(finding: Finding): Promise<void> {
    const { server, limits, minimiseRunsMax } = this.options;
    const expected = await this.expectedFor(finding.file);
    const scene = this.sceneOf(finding.file);
    const failureOf = async (script: Script, staleMsMax: number): Promise<Failure | null> => {
      const failure = await runScript(server, scene, script, expected, { ...limits, staleMsMax });
      return isSameFailure(finding.failure, failure) ? failure : null;
    };
    const quick = Math.min(limits.staleMsMax, SHORTEN_STALE_MS_MAX);
    const shorter = await minimise(finding.script, async script => await failureOf(script, quick) !== null, minimiseRunsMax);
    // The short wait can mistake a slow answer for a wrong one.
    const confirmed = await failureOf(shorter, limits.staleMsMax);
    if (confirmed) Object.assign(finding, { script: shorter, failure: confirmed });
  }

  async run({ firstSeed, runsMax, msMax, jobs }: { firstSeed: number; runsMax: number; msMax: number; jobs: number }):
    Promise<{ runs: number; findings: Finding[]; slowest: [string, number][] }> {
    const deadline = performance.now() + msMax;
    let runs = 0;
    const work = async (): Promise<void> => {
      while (runs < runsMax && performance.now() < deadline) await this.runSeed(firstSeed + runs++);
    };
    await Promise.all(Array.from({ length: jobs }, work));
    return { runs, findings: this.findings, slowest: [...this.slowest].sort((a, b) => b[1] - a[1]) };
  }
}
