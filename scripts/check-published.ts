#!/usr/bin/env bun
/**
 * Fail unless a registry offers its users exactly the released version.
 *
 * Usage: bun scripts/check-published.ts <marketplace|npm> <X.Y.Z> [--wait-minutes N]
 *
 * v0.9.0 and v0.9.1 never reached the Marketplace, and npm stayed at 0.8.65
 * through v0.10.0, while the GitHub releases looked complete. This asks the
 * registry itself, as an editor does. It compares the version *offered*, not
 * whether the version exists: an editor also ignores a release that is lower
 * than the one already published.
 */

export type Registry = "marketplace" | "npm";

const EXTENSION_ID = "thesmuks.pike-language-server";
const NPM_PACKAGE = "pike-language-server";
const REQUEST_TIMEOUT_MS = 15_000;
const POLL_INTERVAL_MS = 30_000;
const WAIT_MINUTES_MAX = 60;

/** Read the offered version out of a registry's answer; throw when there is none. */
export function offeredVersion(registry: Registry, answer: any): string {
  const version = registry === "npm"
    ? answer?.["dist-tags"]?.latest
    : answer?.results?.[0]?.extensions?.[0]?.versions?.[0]?.version;
  if (typeof version !== "string") throw new Error(`${registry} answered without a version`);
  return version;
}

async function fetchAnswer(registry: Registry): Promise<unknown> {
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const response = registry === "npm"
    ? await fetch(`https://registry.npmjs.org/${NPM_PACKAGE}`, { signal })
    : await fetch("https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery", {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json;api-version=7.2-preview.1",
      },
      // filterType 7 is the extension's full name; flag 0x200 is "latest version only".
      body: JSON.stringify({
        filters: [{ criteria: [{ filterType: 7, value: EXTENSION_ID }] }],
        flags: 0x200,
      }),
    });
  if (!response.ok) throw new Error(`${registry} answered HTTP ${response.status}`);
  return response.json();
}

/** Ask up to `attemptsMax` times; return null on a match, else the last problem seen. */
export async function waitUntilOffered(
  registry: Registry,
  expected: string,
  attemptsMax: number,
  ask: (registry: Registry) => Promise<unknown> = fetchAnswer,
  pause: () => Promise<unknown> = () => Bun.sleep(POLL_INTERVAL_MS),
): Promise<string | null> {
  if (!(attemptsMax >= 1)) throw new Error("attemptsMax must be at least 1");
  let problem = "";
  for (let attempt = 1; attempt <= attemptsMax; attempt++) {
    if (attempt > 1) await pause();
    try {
      const offered = offeredVersion(registry, await ask(registry));
      if (offered === expected) return null;
      problem = `${registry} offers ${offered}, not ${expected}`;
    } catch (error) {
      // Retried, because a registry blip is not a failed release; reported if it lasts.
      problem = `${registry} could not be read: ${error instanceof Error ? error.message : error}`;
    }
    console.error(`[${attempt}/${attemptsMax}] ${problem}`);
  }
  return problem;
}

async function main(): Promise<void> {
  const [registry, version, flag, minutes = "0"] = process.argv.slice(2);
  const waitMinutes = Number(minutes);
  const isUsable = (registry === "marketplace" || registry === "npm")
    && /^\d+\.\d+\.\d+$/.test(version ?? "")
    && (flag === undefined || flag === "--wait-minutes")
    && waitMinutes >= 0 && waitMinutes <= WAIT_MINUTES_MAX;
  if (!isUsable) {
    console.error("usage: bun scripts/check-published.ts <marketplace|npm> <X.Y.Z> [--wait-minutes 0-60]");
    process.exit(2);
  }
  const attemptsMax = 1 + Math.floor((waitMinutes * 60_000) / POLL_INTERVAL_MS);
  const problem = await waitUntilOffered(registry as Registry, version, attemptsMax);
  if (problem !== null) {
    console.error(`FAIL: ${problem}. Users do not get this release: fix the publish job, then \`gh run rerun <run-id> --failed\`.`);
    process.exit(1);
  }
  console.log(`${registry} offers ${version}`);
}

if (import.meta.main) await main();
