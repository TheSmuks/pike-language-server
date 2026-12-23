/** The target of an inherit or import: a class, or a whole file as a program. */

import type { Declaration } from "./symbolTable";

export type Target = { uri: string; decl: Declaration };

/** Synthesize a top-of-file class declaration for files with no explicit class. */
export function synthesizeFileClassDecl(name: string, uri: string): Target {
  return {
    uri,
    decl: {
      id: -1,
      name,
      kind: "class",
      nameRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
      scopeId: -1,
    },
  };
}
