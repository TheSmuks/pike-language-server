/**
 * A leading `.` starts a name in the file's own directory module (#219); a
 * `.` after an expression indexes that expression. Each case below is a line
 * with the cursor at its end.
 *
 * Positive cases are valid Pike (Pike 8.0.1116 runs `.helper("world")`,
 * `.sib()->sibfn()` and `.Other.K` from M.pmod/c.pike). The negative cases are
 * member access, a float, a range and a string, which must keep their own
 * completion.
 */

import { describe, test, expect } from "bun:test";
import { isRelativeModulePosition } from "../../server/src/features/completion-relativeModule";

const at = (text: string): boolean => isRelativeModulePosition(text, text.length);

describe("isRelativeModulePosition", () => {
  test.each([
    ".",
    ".he",
    "  string x = .he",
    "  write(.he",
    "  foo(a, .Oth",
    "  return .he",
    "  x = y + .he",
  ])("a leading dot: %p", (text) => {
    expect(at(text)).toBe(true);
  });

  test.each([
    "  obj.he",
    "  obj .he",
    "  f().he",
    "  arr[0].he",
    "  Stdio.File",
    "  float f = 1.",
    "  arr[1..",
    '  "abc".',
    "  string x = he",
  ])("not a leading dot: %p", (text) => {
    expect(at(text)).toBe(false);
  });
});
