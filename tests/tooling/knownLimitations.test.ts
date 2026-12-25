/**
 * scripts/check-known-limitations.ts, without the network: the fixture is the
 * answer GitHub gave on 2026-12-25 for one open and two closed issues.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { closedIssueProblems, listedIssues, stateQuery } from "../../scripts/check-known-limitations";

const ROOT = resolve(import.meta.dir, "..", "..");
const ANSWER = JSON.parse(readFileSync(resolve(import.meta.dir, "fixtures", "known-limitations-states.json"), "utf8"));
const LIST = `# Known limitations

- No C symbols: [#228](https://github.com/TheSmuks/pike-language-server/issues/228)
- No master: [#234](https://github.com/TheSmuks/pike-language-server/issues/234)
- Damages lines: [pike-fmt#30](https://github.com/TheSmuks/pike-fmt/issues/30)
`;

describe("check-known-limitations", () => {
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

  test("does not pass on nothing: an empty list, a line without an issue, a missing answer", () => {
    expect(() => listedIssues("# Known limitations\n")).toThrow("no issue link found");
    expect(() => listedIssues("- Something is slow\n")).toThrow("without an issue link");
    expect(() => closedIssueProblems(listedIssues(LIST), { data: { issue0: { issue: null } } })).toThrow("no state for");
  });

  test("the shipped list can be read, and names no issue twice", () => {
    const issues = listedIssues(readFileSync(resolve(ROOT, "docs", "known-limitations.md"), "utf8"));
    const names = issues.map((issue) => `${issue.owner}/${issue.repository}#${issue.number}`);
    expect(new Set(names).size).toBe(names.length);
  });
});
