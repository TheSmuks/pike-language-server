/** Markdown as text: the marks go, Pike code keeps every character. */

import { expect, test } from "bun:test";
import predef from "../../server/src/data/predef-autodoc.json";
import stdlib from "../../server/src/data/stdlib-autodoc.json";
import { markdownToPlainText } from "../../server/src/util/plainText";

test("code keeps every character", () => {
  expect(markdownToPlainText("```pike\nint `*(int **a) // `x` **b**\n```\n\nSee `a ** b ** c` and `` `+ ``.\n"))
    .toBe("int `*(int **a) // `x` **b**\n\nSee a ** b ** c and `+.");
});

test("prose loses its marks", () => {
  expect(markdownToPlainText("## Title\n**Returns:** the *first* **`x` of it**, a \\* b &lt;c&gt; [Pike](https://pike.lysator.liu.se)"))
    .toBe("Title\nReturns: the first x of it, a * b <c> Pike (https://pike.lysator.liu.se)");
});

test("prose about operators stays as it is", () => {
  expect(markdownToPlainText("2 ** 3 ** 4 and a * b * c and snake_case_name")).toBe("2 ** 3 ** 4 and a * b * c and snake_case_name");
});

test("no bundled documentation keeps a fence or a bold label", () => {
  const all = [...Object.values(stdlib), ...Object.values(predef)].map(({ markdown }) => markdown).filter(Boolean);
  expect(all.length).toBeGreaterThan(9_000);
  const left = all.map(markdownToPlainText).filter((text) => /^\s*```|^\*\*\w+:\*\*/m.test(text));
  expect(left).toEqual([]);
});
