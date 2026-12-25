/**
 * A dry run of release.yml publishes nothing, and a release's files all get a
 * checksum and an attestation.
 *
 * The workflow can only be run for real by releasing. So it also starts by
 * hand, and then every step that reaches users must skip. Method: read the
 * file. A step that publishes without the condition fails here, as does an
 * uploaded file that never reaches the checksums job.
 */

import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

interface Step { name?: string; uses?: string; run?: string; if?: string; with?: Record<string, string> }
interface Job { needs?: string | string[]; if?: string; permissions?: Record<string, string>; steps: Step[] }

const WORKFLOW = Bun.YAML.parse(readFileSync(
  join(resolve(import.meta.dir, "..", ".."), ".github", "workflows", "release.yml"), "utf8")) as { jobs: Record<string, Job> };

const PUBLISHES = /\bgh release (?:upload|edit|create|delete)\b|\bpublish\b|check-published/;
const ONLY_ON_RELEASE = "github.event_name == 'release'";

const steps = Object.entries(WORKFLOW.jobs).flatMap(([job, { if: jobIf = "", steps: list }]) =>
  list.map(step => ({ job, jobIf, step, label: `${job}: ${step.name ?? step.uses ?? step.run}` })));
/** The command without its comments, which may say "publish". */
const commandOf = ({ run = "" }: Step): string => run.replace(/^\s*#.*$/gm, "");

describe("release.yml", () => {
  test("skips every publishing step in a dry run", () => {
    const publishing = steps.filter(({ step }) => PUBLISHES.test(commandOf(step)));
    expect(publishing.map(({ label }) => label)).toEqual([
      "build-vsix: Upload to GitHub Release",
      "build-vsix: Publish to VS Code Marketplace",
      "build-binaries: Upload binaries to GitHub Release",
      "build-tarball: Upload tarball to GitHub Release",
      "publish-npm: Publish to npm",
      "checksums: Upload checksums to GitHub Release",
      "verify-published: Check the version ${{ matrix.registry }} offers",
    ]);
    const unguarded = publishing.filter(({ step, jobIf }) =>
      step.if !== ONLY_ON_RELEASE && !jobIf.includes(`&& ${ONLY_ON_RELEASE} &&`));
    expect(unguarded.map(({ label }) => label)).toEqual([]);
  });

  test("hands every job's release files to the checksums job", () => {
    const uploaders = steps.filter(({ job, step }) => job !== "checksums" && /gh release upload/.test(commandOf(step)))
      .map(({ job }) => job);
    const keepers = steps.filter(({ step }) =>
      step.uses?.startsWith("actions/upload-artifact@") && step.with?.name?.startsWith("release-")).map(({ job }) => job);
    expect(keepers).toEqual(uploaders);
    expect(WORKFLOW.jobs.checksums.needs).toEqual(["verify-release", ...uploaders]);
  });

  test("only the checksums job may write attestations", () => {
    const allowed = Object.entries(WORKFLOW.jobs).filter(([, job]) => job.permissions?.attestations);
    expect(allowed.map(([name]) => name)).toEqual(["checksums"]);
  });
});
