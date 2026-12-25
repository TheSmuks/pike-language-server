/** What a selection becomes on its way to Hilfe, whose line editor takes control characters for commands. */

import { expect, test } from "bun:test";
import { hilfeInput, hilfeText } from "../../client/hilfeInput";

test("code reaches Hilfe as it is, whatever a shell would make of it", () => {
  const code = "string s = \"$(id) `id` 'x' ; \\\" \\n\";\nwrite(s);";
  expect(hilfeText(code)).toBe(code);
});

test("a tab is not a request for completion", () => {
  expect(hilfeText("\tint x;\twrite(\"a\tb\"); int c = '\t';")).toBe("    int x;    write(\"a\\tb\"); int c = '\\t';");
});

test("no character is a command to the line editor", () => {
  expect(hilfeText("a\x03b\x04c\x1b[Ad\x7f\r\ne\rf")).toBe("abc[Ad\ne\nf");
});

test("behind the text is more than Hilfe can hold back", () => {
  for (const code of ["write(1);", "write(1);\n"]) expect(hilfeInput(code)).toBe(`write(1);\n${"\0".repeat(1024)}`);
});
