#!/usr/bin/env bun
/**
 * Keep docs/known-limitations.md and the issues it links to in step.
 *
 * Users read the list to learn what does not work. Lines pointed at closed
 * issues, and nobody could tell whether the limitation was gone or the issue was
 * closed by mistake: both had happened.
 *
 * Usage:
 *   bun scripts/check-known-limitations.ts --pull-request
 *     Fails when the pull request closes a listed issue and keeps its line. Reads
 *     the event ($GITHUB_EVENT_PATH) and `git log`, never the network, so only a
 *     change to the pull request can change the answer.
 *   bun scripts/check-known-limitations.ts --live
 *     Fails when a listed issue is closed, or is no issue. Needs `gh`, signed in or
 *     with GH_TOKEN set. Runs daily and on main, not on pull requests: an issue
 *     closed by hand must not fail somebody else's branch.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const LIST_NAME = "docs/known-limitations.md";
const LIST_PATH = resolve(import.meta.dir, "..", "docs", "known-limitations.md");
const ATTEMPTS_MAX = 3;
const PAUSE_MS = 5_000;
const ISSUE_URL_RE = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)/g;

/** A failure whose message says it all: the cause, and what to do. */
class CheckError extends Error {}

export interface ListedIssue {
  owner: string;
  repository: string;
  number: number;
  /** 1-based line of the list. */
  line: number;
}

const nameOf = (issue: ListedIssue): string => `${issue.owner}/${issue.repository}#${issue.number}`;

/** The issues the list links to. Throws on a limitation without one, and on an empty list. */
export function listedIssues(markdown: string): ListedIssue[] {
  const issues: ListedIssue[] = [];
  markdown.split("\n").forEach((text, index) => {
    const links = [...text.matchAll(ISSUE_URL_RE)];
    if (text.startsWith("- ") && links.length === 0) {
      throw new CheckError(`${LIST_NAME}:${index + 1}: a limitation without an issue link. File an issue and link it.`);
    }
    for (const [, owner, repository, number] of links) {
      issues.push({ owner, repository, number: Number(number), line: index + 1 });
    }
  });
  if (issues.length === 0) throw new CheckError(`${LIST_NAME}: no issue link found. The list moved or its format changed.`);
  return issues;
}

// ---------------------------------------------------------------------------
// --pull-request
// ---------------------------------------------------------------------------

/**
 * GitHub's closing keywords and the ways it lets an issue be named. Each issue
 * needs its own keyword: "Fixes #1, #2" closes only #1.
 * https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue
 */
const CLOSING_RE = new RegExp(
  String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+` +
  String.raw`(?:https://github\.com/([\w.-]+/[\w.-]+)/issues/|([\w.-]+/[\w.-]+)?#|GH-)(\d+)\b`, "gi");

/** Text GitHub shows but does not act on: code, and comments of a template. */
const INERT_RE = /```[\s\S]*?(?:```|$)|`[^`\n]*`|<!--[\s\S]*?(?:-->|$)/g;

/** The issues `text` closes when it is merged into `repository`, as "owner/repo#n" in lower case. */
export function closedByText(text: string, repository: string): Set<string> {
  return new Set([...text.replace(INERT_RE, " ").matchAll(CLOSING_RE)]
    .map(([, fromUrl, named, number]) => `${fromUrl ?? named ?? repository}#${number}`.toLowerCase()));
}

/** One message for each listed issue that one of `texts` closes. */
export function stillListedProblems(issues: ListedIssue[], texts: string[], repository: string): string[] {
  // Each text on its own: a code fence left open in one must not hide the next.
  const closed = new Set(texts.flatMap((text) => [...closedByText(text, repository)]));
  return issues.filter((issue) => closed.has(nameOf(issue).toLowerCase()))
    .map((issue) => `${LIST_NAME}:${issue.line}: this pull request closes ${nameOf(issue)}, but the line is still there`);
}

/** The title, body and commit messages of the pull request in the event at `eventPath`. */
function pullRequestTexts(eventPath: string | undefined): { texts: string[]; repository: string } {
  if (!eventPath) throw new CheckError("GITHUB_EVENT_PATH is not set. --pull-request runs in a pull_request workflow.");
  const event = JSON.parse(readFileSync(eventPath, "utf8"));
  const { title, body, base, head } = event.pull_request ?? {};
  if (!base || !head) throw new CheckError("the event is not a pull request. Use --live elsewhere.");
  const log = Bun.spawnSync(["git", "log", "--format=%B%x00", `${base.sha}..${head.sha}`]);
  if (!log.success) {
    throw new CheckError(`git cannot list the commits: ${firstLine(log.stderr.toString())}. Check out with fetch-depth: 0.`);
  }
  return { texts: [title, body ?? "", ...log.stdout.toString().split("\0")], repository: event.repository.full_name };
}

// ---------------------------------------------------------------------------
// --live
// ---------------------------------------------------------------------------

/** One GraphQL query for all issues; the answer to the nth one is `issue<n>`. */
export function stateQuery(issues: ListedIssue[]): string {
  const fields = issues.map((issue, n) =>
    `issue${n}: repository(owner: "${issue.owner}", name: "${issue.repository}") { issue(number: ${issue.number}) { state } }`);
  return `{ ${fields.join(" ")} }`;
}

/** One message for each listed issue that is closed or is no issue. */
export function closedIssueProblems(issues: ListedIssue[], answer: any): string[] {
  const problems: string[] = [];
  issues.forEach((issue, n) => {
    const state = answer.data[`issue${n}`]?.issue?.state;
    if (state === "OPEN") return;
    const error = answer.errors?.find((candidate: any) => candidate.path?.[0] === `issue${n}`);
    // A pull request, a wrong number or a repository that is gone.
    const problem = state === "CLOSED" ? "is closed"
      : error?.type === "NOT_FOUND" ? "is not an issue"
      : `has no state: ${error?.message ?? "GitHub did not say why"}`;
    problems.push(`${LIST_NAME}:${issue.line}: ${nameOf(issue)} ${problem}`);
  });
  return problems;
}

const firstLine = (text: string): string => text.trim().split("\n")[0] ?? "";

/**
 * What GitHub answered, or null when it did not and asking again may help.
 *
 * `gh` exits with 1 also when one of several issues is missing; the answer about
 * the others is on stdout then.
 */
export function readAnswer(exitCode: number | null, stdout: string, stderr: string): any {
  if (exitCode === 4) throw new CheckError("gh is not signed in. Set GH_TOKEN, or run: gh auth login");
  let answer: any;
  try {
    answer = JSON.parse(stdout);
  } catch {
    return null; // No connection, or an error page of a proxy.
  }
  if (answer.data) return answer;
  const cause = answer.message ?? answer.errors?.[0]?.message ?? firstLine(stderr);
  throw new CheckError(`GitHub refused the question: ${cause}. Check GH_TOKEN, or run: gh auth status`);
}

async function askGitHub(query: string): Promise<any> {
  if (!Bun.which("gh")) throw new CheckError("gh is not installed. Get it from https://cli.github.com");
  let problem = "";
  for (let attempt = 1; attempt <= ATTEMPTS_MAX; attempt++) {
    if (attempt > 1) await Bun.sleep(PAUSE_MS);
    const { exitCode, stdout, stderr } = Bun.spawnSync(["gh", "api", "graphql", "-f", `query=${query}`]);
    const answer = readAnswer(exitCode, stdout.toString(), stderr.toString());
    if (answer !== null) return answer;
    problem = firstLine(stderr.toString());
  }
  throw new CheckError(`GitHub did not answer ${ATTEMPTS_MAX} times: ${problem}. Run the check again later.`);
}

// ---------------------------------------------------------------------------

async function main(mode: string | undefined): Promise<void> {
  const issues = listedIssues(readFileSync(LIST_PATH, "utf8"));
  let problems: string[];
  if (mode === "--pull-request") {
    const { texts, repository } = pullRequestTexts(process.env.GITHUB_EVENT_PATH);
    problems = stillListedProblems(issues, texts, repository);
  } else if (mode === "--live") {
    problems = closedIssueProblems(issues, await askGitHub(stateQuery(issues)));
  } else {
    throw new CheckError("say what to check: --pull-request or --live");
  }
  if (problems.length === 0) {
    console.log(`known limitations: ${issues.length} listed issues, ${mode === "--live" ? "all open" : "none closed by this pull request"}`);
    return;
  }
  console.error(problems.join("\n"));
  console.error("Fix: remove the line if the limitation is gone. If it remains, link the open issue that tracks it.");
  process.exitCode = 1;
}

if (import.meta.main) {
  try {
    await main(process.argv[2]);
  } catch (error) {
    if (!(error instanceof CheckError)) throw error;
    console.error(`known limitations: ${error.message}`);
    process.exitCode = 1;
  }
}
