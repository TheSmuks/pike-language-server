/** The walkthrough leads somewhere: its files exist, and its sample does what it says. */

import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { INSTALL_GUIDE_PATH } from "../../server/src/pikeNotFound";
import { PIKE_BINARY, pikeAvailable } from "../helpers/pikeAvailable";

const ROOT = join(import.meta.dir, "..", "..");
const WALKTHROUGH = join(ROOT, "client", "walkthrough");
const read = (file: string): string => readFileSync(join(WALKTHROUGH, file), "utf8");
const { walkthroughs: [walkthrough] } = JSON.parse(readFileSync(join(ROOT, "extension.package.json"), "utf8")).contributes;

test("every step shows a file that exists, and the first is the page the server links to", () => {
  const pages = walkthrough.steps.map((step: { media: { markdown: string } }) => step.media.markdown);
  expect(pages).toHaveLength(3);
  for (const page of pages) expect(existsSync(join(ROOT, page)), page).toBe(true);
  expect(pages[0]).toBe(INSTALL_GUIDE_PATH);
});

test("the page about the sample shows the sample", () => {
  expect(read("sample.md")).toContain(`\`\`\`pike\n${read("hello.pike")}\`\`\``);
});

test.skipIf(!pikeAvailable)("the sample prints what the page about running it says", () => {
  const { stdout, stderr } = Bun.spawnSync([PIKE_BINARY, "-W", join(WALKTHROUGH, "hello.pike")], { stdout: "pipe", stderr: "pipe" });
  expect(stderr.toString()).toBe("");
  expect(read("run.md")).toContain(`\`\`\`text\n${stdout.toString()}\`\`\``);
});
