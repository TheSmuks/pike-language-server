#!/usr/bin/env bun
/**
 * Fail when a workflow, or a shell script, downloads without a retry.
 *
 * Usage: bun scripts/check-fetch-retries.ts
 *
 * A pull request went red because one curl got a 503. This reads every `run`
 * step of .github/workflows and .github/actions and every scripts/*.sh, and
 * names each download that gives up on the first failure. tests/tooling runs
 * it in the test gate.
 *
 * Not covered, because they retry by themselves: `uses:` actions, `pmp
 * install`'s HTTP requests, the VS Code download of @vscode/test-electron, and
 * scripts/check-published.ts, which polls. `gh api` calls are not downloads.
 */

import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

interface ShellText { where: string; text: string }
interface UnretriedFetch { where: string; command: string }

/** A command that reads from the network, at the start of a command. */
const FETCH = new RegExp(
  String.raw`(?:^|[;&|(!]|\b(?:if|then|do|else|sudo|env|exec|time|nice)\s)\s*(?:\w+=\S*\s+)*` +
  String.raw`(?:"?\$?[\w/.{}~-]*/)?(curl|wget|npx|bunx|git\s+(?:clone|fetch|pull)|gh\s+release\s+(?:download|upload)` +
  String.raw`|(?:bun|npm|pnpm|yarn)\s+(?:install|add|ci|i|x)|pip3?\s+install|pmp"?\s+install` +
  String.raw`|apt(?:-get)?\s+(?:-\S+\s+)*(?:update|install)|bun\s+build\s[^;&|]*--compile)(?=["\s]|$)`);

const HOW_TO_FIX = `Give each one a bounded retry:
  curl      curl --fail --location --retry 5 --retry-all-errors --output <file> <url>
            (to a file: a retry in the middle of a pipe feeds the reader twice)
  the rest  bash scripts/retry.sh <command>
A command that needs no network can say so: npm install --offline.`;

/** Drop here-document bodies: they are data, not commands. */
function withoutHereDocuments(text: string): string {
  return text.replace(/(<<-?\s*(['"]?)(\w+)\2[^\n]*\n)[\s\S]*?\n[ \t]*\3(?=\n|$)/g, "$1");
}

/** One command line per entry, continuation lines joined, comments gone. */
function commandLines(text: string): string[] {
  return withoutHereDocuments(text).replace(/\\\r?\n/g, " ").split("\n")
    .map(line => line.replace(/(^|\s)#.*$/, "").trim().replace(/\s+/g, " "))
    .filter(line => line !== "" && !/^(echo|printf)\b/.test(line));
}

function hasRetry(command: string): boolean {
  if (/(^|\s)(bash )?\S*scripts\/retry\.sh"? /.test(command)) return true;
  if (/\bnpm install\b/.test(command)) return command.includes("--offline");
  if (!/\bcurl\b/.test(command)) return false;
  return /--retry \d+/.test(command) && command.includes("--retry-all-errors") &&
    /--fail\b|\s-\w*f/.test(command) && !command.includes("|");
}

export function unretriedFetches({ where, text }: ShellText): UnretriedFetch[] {
  return commandLines(text)
    .filter(command => FETCH.test(command) && !hasRetry(command))
    .map(command => ({ where, command }));
}

/** Every string under a `run` key, wherever it stands in the file. */
function runSteps(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(runSteps);
  if (node === null || typeof node !== "object") return [];
  return Object.entries(node).flatMap(([key, value]) =>
    key === "run" && typeof value === "string" ? [value] : runSteps(value));
}

export function readShellTexts(root: string): ShellText[] {
  const yaml = [...new Glob(".github/{workflows,actions}/**/*.{yml,yaml}").scanSync({ cwd: root, dot: true })];
  const scripts = [...new Glob("scripts/**/*.sh").scanSync({ cwd: root })];
  // An empty list would pass, so a moved folder must not go unnoticed.
  if (yaml.length === 0 || scripts.length === 0) throw new Error(`no workflows or scripts under ${root}`);
  const read = (file: string) => readFileSync(join(root, file), "utf8");
  return [
    ...yaml.sort().flatMap(where => runSteps(Bun.YAML.parse(read(where))).map(text => ({ where, text }))),
    ...scripts.filter(file => file !== "scripts/retry.sh").sort().map(where => ({ where, text: read(where) })),
  ];
}

if (import.meta.main) {
  const found = readShellTexts(resolve(import.meta.dir, "..")).flatMap(unretriedFetches);
  for (const { where, command } of found) console.error(`${where}: ${command}`);
  console.log(`Downloads without a retry: ${found.length}`);
  if (found.length > 0) {
    console.error(HOW_TO_FIX);
    process.exit(1);
  }
}
