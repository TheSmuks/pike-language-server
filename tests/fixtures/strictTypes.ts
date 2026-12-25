/**
 * Programs without `#pragma strict_types`, each with a reason to lose a line or
 * to move one when the server looks at it as if it had the pragma (ADR 0061).
 * What `pike` prints about them is read when the test runs.
 */

export interface StrictProgram { name: string; source: string; files?: Readonly<Record<string, string>> }

/** Two lines of which the second is reported only under the pragma. */
const INDEXES_MIXED = "mixed box;\nint open() { return box->lid; }\n";
const HEADER = "mixed held;\nint hold() { return held->grip; }\n";

export const STRICT_PROGRAMS: readonly StrictProgram[] = [
  { name: "a member of mixed", source: INDEXES_MIXED },
  { name: "a #! line", source: `#!/usr/bin/env pike\n${INDEXES_MIXED}` },
  { name: "a #charset line", source: `#charset utf-8\nstring name = "\u00e5\u4e16";\n${INDEXES_MIXED}` },
  { name: "a #pike line, which makes an error of a warning", source: `#pike 7.8\nint count = "x";\n${INDEXES_MIXED}int f() { int idle = 1; int bare; return 0; }\n` },
  { name: "CRLF line ends", source: `int f() { int idle = 1; return 0; }\n${INDEXES_MIXED}`.replaceAll("\n", "\r\n") },
  { name: "no line end at the end", source: INDEXES_MIXED.trimEnd() },
  { name: "a string over several lines", source: `string page = #"\n#pragma strict_types\n";\n${INDEXES_MIXED}` },
  { name: "the pragma in a comment", source: `/*\n#pragma strict_types\n*/\n${INDEXES_MIXED}` },
  { name: "the pragma in a part that is left out", source: `#if 0\n#pragma strict_types\n#endif\n${INDEXES_MIXED}` },
  { name: "a macro over several lines", source: `#define LID(box) \\\n  box-> \\\n  lid\nmixed box;\nint open() { return LID(box); }\n` },
  { name: "another warning on the same line", source: "mixed box;\nint open() { int bare; int idle = 1; return box->lid; }\n" },
  { name: "an error, after which Pike keeps its warnings", source: `${INDEXES_MIXED}int broken() { return nope; }\n` },
  { name: "a syntax error", source: `${INDEXES_MIXED}void f( { }\n` },
  { name: "a directive that does not compile", source: `#include "missing.h"\n${INDEXES_MIXED}` },
  { name: "messages in a header", source: `int first;\n#include "hold.h"\n${INDEXES_MIXED}`, files: { "hold.h": HEADER } },
  { name: "a header with the pragma", source: `int f() { int idle = 1; return 0; }\n#include "strict.h"\n${INDEXES_MIXED}`, files: { "strict.h": `#pragma strict_types\n${HEADER}` } },
  { name: "an inherited file with a warning of its own", source: `inherit "base.pike";\n${INDEXES_MIXED}`, files: { "base.pike": `\nint f() { int bare; return 0; }\n${HEADER}` } },
  { name: "an inherited file that does not compile", source: `inherit "broken.pike";\n${INDEXES_MIXED}`, files: { "broken.pike": "\nint f() { return nope; }\n" } },
  { name: "two equal messages on a line, and one without the pragma", source: "int f() { int a; { int a = 1; } { int a = 1; } return 0; }\n" },
  { name: "nothing to say", source: "int main() { return 0; }\n" },
  { name: "an empty file", source: "" },
];
