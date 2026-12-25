/**
 * Half of an emoji in the source does not cost a file its diagnostics.
 *
 * JavaScript strings may hold one: an edit that cuts an emoji in two leaves a
 * lone surrogate in the document. Pike's JSON decoder refuses such a string, so
 * the file got no diagnostics at all. Found by tools/edit-fuzz, seed 4209.
 *
 * Pike must say the same about a program with the half as about one with the whole.
 */

import { expect, test } from "bun:test";
import { PikeWorker } from "../../server/src/features/pikeWorker";
import { pikeAvailable } from "../helpers/pikeAvailable";

const sourceWith = (comment: string): string => `// ${comment}\nint main() { return missing; }\n`;

test.skipIf(!pikeAvailable)("Pike still compiles the file", async () => {
  const worker = new PikeWorker();
  try {
    const whole = await worker.diagnose(sourceWith("😀"), "/tmp/whole.pike");
    const half = await worker.diagnose(sourceWith("😀".slice(1)), "/tmp/half.pike");
    expect(whole.diagnostics.length).toBeGreaterThan(0);
    expect(half.diagnostics).toEqual(whole.diagnostics);
  } finally {
    worker.stop();
  }
});
