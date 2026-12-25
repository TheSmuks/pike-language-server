/**
 * docs/ci.md names the workflows and jobs that exist, and no others.
 *
 * It described a `build-pike` job long after the job was gone (#327).
 * Method: compare its tables with the workflow files. A new job must also be
 * in the `needs` of ci.yml's dispatched-status, or a run started by hand
 * reports success without it.
 */

import { describe, test, expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const WORKFLOWS_DIR = join(REPO_ROOT, ".github", "workflows");
const GUIDE = readFileSync(join(REPO_ROOT, "docs", "ci.md"), "utf8");

interface Workflow { jobs: Record<string, { needs?: string | string[] }> }

function readWorkflow(file: string): Workflow {
  return Bun.YAML.parse(readFileSync(join(WORKFLOWS_DIR, file), "utf8")) as Workflow;
}

/** The names in the first column of the table under a heading, sorted. */
function tableNames(heading: string): string[] {
  const section = GUIDE.split(/^## /m).find(part => part.startsWith(`${heading}\n`));
  if (!section) throw new Error(`docs/ci.md has no section "${heading}"`);
  return [...section.matchAll(/^\| `([^`]+)` \|/gm)].map(match => match[1]).sort();
}

describe("docs/ci.md", () => {
  test("lists every workflow file", () => {
    expect(tableNames("Workflows")).toEqual(readdirSync(WORKFLOWS_DIR).sort());
  });

  test.each(["ci.yml", "release.yml"])("lists every job of %s", (file) => {
    expect(tableNames(`Jobs of \`${file}\``)).toEqual(Object.keys(readWorkflow(file).jobs).sort());
  });
});

test("a run of ci.yml started by hand reports on every job", () => {
  const { "dispatched-status": status, ...others } = readWorkflow("ci.yml").jobs;
  expect([...status.needs ?? []].sort()).toEqual(Object.keys(others).sort());
});
