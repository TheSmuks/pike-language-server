#!/usr/bin/env bun
/**
 * Fail when docs/known-limitations.md lists an issue that is closed.
 *
 * Usage: bun scripts/check-known-limitations.ts
 * Needs `gh`, signed in or with GH_TOKEN set.
 *
 * Users read the list to learn what does not work. Lines pointed at closed
 * issues, and nobody could tell whether the limitation was gone or the issue was
 * closed by mistake: both had happened.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const LIST_PATH = resolve(import.meta.dir, "..", "docs", "known-limitations.md");
const ATTEMPTS_MAX = 3;
const PAUSE_MS = 5_000;
const ISSUE_URL_RE = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)/g;

export interface ListedIssue {
  owner: string;
  repository: string;
  number: number;
  /** 1-based line of the list. */
  line: number;
}

/** The issues the list links to. Throws on a limitation without one, and on an empty list. */
export function listedIssues(markdown: string): ListedIssue[] {
  const issues: ListedIssue[] = [];
  markdown.split("\n").forEach((text, index) => {
    const links = [...text.matchAll(ISSUE_URL_RE)];
    if (text.startsWith("- ") && links.length === 0) {
      throw new Error(`line ${index + 1} lists a limitation without an issue link`);
    }
    for (const [, owner, repository, number] of links) {
      issues.push({ owner, repository, number: Number(number), line: index + 1 });
    }
  });
  if (issues.length === 0) throw new Error("no issue link found: the list moved or its format changed");
  return issues;
}

/** One GraphQL query for all issues; the answer to the nth one is `issue<n>`. */
export function stateQuery(issues: ListedIssue[]): string {
  const fields = issues.map((issue, n) =>
    `issue${n}: repository(owner: "${issue.owner}", name: "${issue.repository}") { issue(number: ${issue.number}) { state } }`);
  return `{ ${fields.join(" ")} }`;
}

/** One message for each listed issue that is closed. Throws when an issue has no answer. */
export function closedIssueProblems(issues: ListedIssue[], answer: any): string[] {
  const problems: string[] = [];
  issues.forEach((issue, n) => {
    const name = `${issue.owner}/${issue.repository}#${issue.number}`;
    const state = answer?.data?.[`issue${n}`]?.issue?.state;
    if (state !== "OPEN" && state !== "CLOSED") throw new Error(`GitHub gave no state for ${name}`);
    if (state === "CLOSED") problems.push(`docs/known-limitations.md:${issue.line}: ${name} is closed`);
  });
  return problems;
}

async function askGitHub(query: string): Promise<unknown> {
  let problem = "";
  for (let attempt = 1; attempt <= ATTEMPTS_MAX; attempt++) {
    if (attempt > 1) await Bun.sleep(PAUSE_MS);
    const result = Bun.spawnSync(["gh", "api", "graphql", "-f", `query=${query}`]);
    if (result.success) return JSON.parse(result.stdout.toString());
    problem = result.stderr.toString().trim();
    console.error(`[${attempt}/${ATTEMPTS_MAX}] ${problem}`);
  }
  throw new Error(`GitHub could not be asked: ${problem}`);
}

async function main(): Promise<void> {
  const issues = listedIssues(readFileSync(LIST_PATH, "utf8"));
  const problems = closedIssueProblems(issues, await askGitHub(stateQuery(issues)));
  if (problems.length === 0) {
    console.log(`known limitations: all ${issues.length} listed issues are open`);
    return;
  }
  console.error(problems.join("\n"));
  console.error("Fix: try the limitation. If it is gone, remove the line.");
  console.error("If it remains, link the open issue that tracks it, or file one.");
  process.exit(1);
}

if (import.meta.main) await main();
