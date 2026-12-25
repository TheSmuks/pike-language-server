/**
 * scripts/check-known-limitations.ts, without the network. The fixtures are
 * what GitHub gave on 2026-12-25: the states of one open and two closed issues,
 * the answer about a pull request number, a missing issue and a missing
 * repository, and pull request #303 as a workflow gets it.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  closedByText, closedIssueProblems, listedIssues, readAnswer, stateQuery, stillListedProblems,
} from "../../scripts/check-known-limitations";

const ROOT = resolve(import.meta.dir, "..", "..");
const ANSWER = JSON.parse(readFileSync(resolve(import.meta.dir, "fixtures", "known-limitations-states.json"), "utf8"));
const NOT_FOUND = readFileSync(resolve(import.meta.dir, "fixtures", "known-limitations-not-found.json"), "utf8");
const EVENT = JSON.parse(readFileSync(resolve(import.meta.dir, "fixtures", "pull-request-event.json"), "utf8"));
const SCRIPT = resolve(ROOT, "scripts", "check-known-limitations.ts");
const REPOSITORY = "TheSmuks/pike-language-server";
const LIST = `# Known limitations

- No C symbols: [#228](https://github.com/TheSmuks/pike-language-server/issues/228)
- No master: [#234](https://github.com/TheSmuks/pike-language-server/issues/234)
- Damages lines: [pike-fmt#30](https://github.com/TheSmuks/pike-fmt/issues/30)
`;

describe("the list and the state of its issues", () => {
  test("names each closed issue and its line, in this and in another repository", () => {
    expect(closedIssueProblems(listedIssues(LIST), ANSWER)).toEqual([
      "docs/known-limitations.md:4: TheSmuks/pike-language-server#234 is closed",
      "docs/known-limitations.md:5: TheSmuks/pike-fmt#30 is closed",
    ]);
  });

  test("passes when every listed issue is open", () => {
    const openOnly = LIST.split("\n").slice(0, 3).join("\n");
    expect(closedIssueProblems(listedIssues(openOnly), ANSWER)).toEqual([]);
  });

  test("asks for exactly the listed issues", () => {
    expect(stateQuery(listedIssues(LIST))).toContain(
      'issue2: repository(owner: "TheSmuks", name: "pike-fmt") { issue(number: 30) { state } }');
  });

  test("does not pass on nothing: an empty list, a line without an issue", () => {
    expect(() => listedIssues("# Known limitations\n")).toThrow("no issue link found");
    expect(() => listedIssues("- Something is slow\n")).toThrow("without an issue link");
  });

  test("the shipped list can be read, and names no issue twice", () => {
    const issues = listedIssues(readFileSync(resolve(ROOT, "docs", "known-limitations.md"), "utf8"));
    const names = issues.map((issue) => `${issue.owner}/${issue.repository}#${issue.number}`);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("what a pull request closes", () => {
  test.each([
    ["Fixes #12", ["12"]],
    ["close #1 closes #2 closed #3 fix #4 fixed #5 resolve #6 resolves #7 resolved #8", ["1", "2", "3", "4", "5", "6", "7", "8"]],
    ["CLOSES: #10, resolves #11 and fixes GH-12", ["10", "11", "12"]],
    ["fixes https://github.com/TheSmuks/pike-language-server/issues/9", ["9"]],
    // GitHub wants a keyword for each issue.
    ["Fixes #1, #2", ["1"]],
    ["Part of #1. See #2. Prefixes #3. This fix is for #4. Fixes#5", []],
    ["Write `Fixes #1` in the body.\n```\nfixes #2\n```\n<!-- Closes #3 -->", []],
    ["", []],
  ])("%s", (text, numbers) => {
    expect([...closedByText(text, REPOSITORY)]).toEqual(numbers.map((number) => `thesmuks/pike-language-server#${number}`));
  });

  test("an issue of another repository is not one of this, and the case of the name does not matter", () => {
    expect([...closedByText("Fixes thesmuks/Pike-Fmt#30, fixes #234", REPOSITORY)]).toEqual(["thesmuks/pike-fmt#30", "thesmuks/pike-language-server#234"]);
    expect(stillListedProblems(listedIssues(LIST), ["fixes thesmuks/Pike-Fmt#30"], REPOSITORY)).toEqual([
      "docs/known-limitations.md:5: this pull request closes TheSmuks/pike-fmt#30, but the line is still there",
    ]);
    expect(stillListedProblems(listedIssues(LIST), ["fixes #30"], REPOSITORY)).toEqual([]);
  });

  test("agrees with GitHub about a real pull request (#303)", () => {
    // `closingIssuesReferences` of #303. #301 is among them because its text
    // says "Found on the way and not fixed: #301": the keyword is all GitHub sees.
    const github = [244, 250, 252, 272, 282, 301];
    const { title, body } = EVENT.pull_request;
    const numbers = [...closedByText(`${title}\n${body}`, EVENT.repository.full_name)].map((name) => Number(name.split("#")[1]));
    expect(numbers.sort((a, b) => a - b)).toEqual(github);
  });

  test("a keyword in a code span closes nothing, as GitHub had it for #326", () => {
    // With the quotes, closingIssuesReferences listed #228. With the code span it did not.
    expect(closedByText('a branch with a commit "Fixes #228" fails', REPOSITORY).size).toBe(1);
    expect(closedByText("a branch with a commit `Fixes #228` fails", REPOSITORY).size).toBe(0);
  });

  test("a code fence left open in one text does not hide the next", () => {
    expect(stillListedProblems(listedIssues(LIST), ["```", "fixes #234"], REPOSITORY)).toHaveLength(1);
  });
});

describe("GitHub's answers", () => {
  const issues = listedIssues(["pike-language-server/issues/228", "pike-language-server/issues/318", "pike-language-server/issues/99999", "no-such-repo-xyz/issues/1"]
    .map((path) => `- Slow: https://github.com/TheSmuks/${path}`).join("\n"));

  test("a pull request number, a missing issue and a missing repository are named with their line", () => {
    // gh exits with 1 here, and its answer is on stdout all the same.
    expect(closedIssueProblems(issues, readAnswer(1, NOT_FOUND, "gh: Could not resolve to a Repository"))).toEqual([
      "docs/known-limitations.md:2: TheSmuks/pike-language-server#318 is not an issue",
      "docs/known-limitations.md:3: TheSmuks/pike-language-server#99999 is not an issue",
      "docs/known-limitations.md:4: TheSmuks/no-such-repo-xyz#1 is not an issue",
    ]);
  });

  test("an issue without a state is a problem, never a pass", () => {
    expect(closedIssueProblems(issues.slice(0, 1), { data: {} })).toEqual([
      "docs/known-limitations.md:1: TheSmuks/pike-language-server#228 has no state: GitHub did not say why",
    ]);
  });

  test("only silence is worth asking again; a refusal says what to do", () => {
    expect(readAnswer(1, "", 'Post "https://api.github.com/graphql": connection refused')).toBeNull();
    expect(readAnswer(1, "<html>Bad gateway</html>", "gh: HTTP 502")).toBeNull();
    expect(() => readAnswer(1, '{"message":"Bad credentials","status":"401"}', "gh: Bad credentials (HTTP 401)")).toThrow(
      "GitHub refused the question: Bad credentials. Check GH_TOKEN");
    expect(() => readAnswer(4, "", "To get started with GitHub CLI, please run:  gh auth login")).toThrow("Set GH_TOKEN");
  });
});

describe("the script", () => {
  const repository = mkdtempSync(join(tmpdir(), "pike-limits-"));
  afterAll(() => { rmSync(repository, { recursive: true, force: true }); });
  const git = (...args: string[]): string => {
    const { status, stdout, stderr } = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: repository, encoding: "utf8" });
    if (status !== 0) throw new Error(stderr);
    return stdout.trim();
  };
  const run = (mode: string, env: Record<string, string> = {}) => {
    const { status, stderr, stdout } = spawnSync(process.execPath, [SCRIPT, mode], { cwd: repository, encoding: "utf8", env: { ...process.env, ...env } });
    return { status, stderr: stderr.trim().split("\n"), stdout };
  };
  /** The recorded pull request with this text and one commit with this message. */
  const checkPullRequest = (text: { title?: string; body?: string | null }, message: string) => {
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "base");
    const base = git("rev-parse", "HEAD");
    git("commit", "-q", "--allow-empty", "-m", message);
    const event = { ...EVENT, pull_request: { ...EVENT.pull_request, title: "fix: a thing", body: null, ...text, base: { sha: base }, head: { sha: git("rev-parse", "HEAD") } } };
    writeFileSync(join(repository, "event.json"), JSON.stringify(event));
    // No network: a proxy that is not there.
    return run("--pull-request", { GITHUB_EVENT_PATH: join(repository, "event.json"), HTTPS_PROXY: "http://127.0.0.1:9" });
  };
  const [listed] = listedIssues(readFileSync(resolve(ROOT, "docs", "known-limitations.md"), "utf8"));
  const closing = `Fixes ${listed!.owner}/${listed!.repository}#${listed!.number}`;

  test.each([
    ["title", { title: closing }, "fix: a thing"],
    ["body", { body: `Text.\n\n${closing}\n` }, "fix: a thing"],
    ["commit message", {}, `fix: a thing\n\n${closing}`],
  ])("a listed issue closed in the %s fails, with the line and the fix", (_where, text, message) => {
    const { status, stderr } = checkPullRequest(text, message);
    expect(status).toBe(1);
    expect(stderr).toEqual([
      `docs/known-limitations.md:${listed!.line}: this pull request closes ${listed!.owner}/${listed!.repository}#${listed!.number}, but the line is still there`,
      "Fix: remove the line if the limitation is gone. If it remains, link the open issue that tracks it.",
    ]);
  });

  test("a pull request that closes no listed issue passes", () => {
    const { status, stdout } = checkPullRequest({ body: "Fixes #1" }, "fix: a thing");
    expect(stdout).toContain("none closed by this pull request");
    expect(status).toBe(0);
  });

  test("what it cannot do is one line with the way out, not a stack", () => {
    expect(run("--pull-request", { GITHUB_EVENT_PATH: "" }).stderr).toEqual([
      "known limitations: GITHUB_EVENT_PATH is not set. --pull-request runs in a pull_request workflow."]);
    expect(run("--live", { PATH: "" }).stderr).toEqual(["known limitations: gh is not installed. Get it from https://cli.github.com"]);
    expect(run("").stderr).toEqual(["known limitations: say what to check: --pull-request or --live"]);
  });
});

/** Which check runs when. A pull request must not fail because of somebody else's closed issue. */
describe("the workflows", () => {
  const workflow = (name: string) => Bun.YAML.parse(readFileSync(resolve(ROOT, ".github", "workflows", name), "utf8")) as any;
  const commands = (name: string): string => JSON.stringify(workflow(name).jobs);

  test("pull requests get the check without the network, main and the schedule the live one", () => {
    expect(Object.keys(workflow("limitations-pull-request.yml").on)).toEqual(["pull_request"]);
    expect(commands("limitations-pull-request.yml")).toContain("check-known-limitations.ts --pull-request");
    expect(Object.keys(workflow("limitations-live.yml").on).sort()).toEqual(["push", "schedule", "workflow_dispatch"]);
    // Every text of the pull request is checked: a run for an older one must not replace it.
    expect(workflow("limitations-pull-request.yml").concurrency).toBeUndefined();
    expect(workflow("limitations-pull-request.yml").on.pull_request.types).toContain("edited");
    expect(commands("limitations-live.yml")).toContain("check-known-limitations.ts --live");
    expect(commands("ci.yml")).not.toContain("check-known-limitations");
  });
});
