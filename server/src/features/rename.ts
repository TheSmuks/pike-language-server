/**
 * Rename provider — workspace-wide symbol renaming.
 *
 * Decision 0016. A rename edits the declaration, the members that override it
 * or that it overrides, and every use of them: exactly the places
 * `occurrences.ts` finds and Find References lists. Where a place may be a use
 * and nothing says so, or something outside the workspace knows the name, it
 * refuses and says why. Half a rename leaves a program that does not run.
 */

import type { CancellationToken } from "vscode-jsonrpc";
import type { WorkspaceIndex } from "./workspaceIndex";
import { readDocument } from "./accessResolver";
import { isIdentifier, nameAtCaret } from "./identifierText";
import { occurrencesAt, type Occurrences } from "./occurrences";
import { otherFolderRefusal } from "./meaningByFolder";
import { newNameRefusal } from "./newNameRefusal";
import { PIKE_KEYWORDS } from "./pikeKeywords";
import { reasonForNothing, refusal, type ProtectedNames } from "./renameRefusal";
import { writtenName } from "./renameText";

export type { ProtectedNames };

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** Pike lets a program declare these, and then nothing in reach can use what they mean. */
const THIS_NAMES: ReadonlySet<string> = new Set(["this", "this_object", "this_program", "this_function"]);

/**
 * Validate that a name is a legal Pike identifier and not a reserved word.
 * Returns an error message if invalid, or null if valid.
 */
export function validateRenameName(newName: string): string | null {
  if (!newName) {
    return "New name cannot be empty.";
  }
  if (!isIdentifier(newName)) {
    return `"${newName}" is not a valid Pike identifier.`;
  }
  if (PIKE_KEYWORDS.has(newName)) {
    return `"${newName}" is a Pike reserved word.`;
  }
  if (THIS_NAMES.has(newName)) {
    return `"${newName}" is how Pike code names the object or program it is in.`;
  }
  // Pike lexer treats any __foo__ pattern as reserved
  if (/^__[a-z].*__$/.test(newName)) {
    return `"${newName}" matches the Pike reserved pattern (__prefix__suffix__).`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A single rename edit location. */
export interface RenameLocation {
  uri: string;
  line: number;
  character: number;
  /** Length of the old name (to build the replacement range). */
  length: number;
}

/** What a rename at a position would do. */
export type RenamePlan =
  /** No name stands there. */
  | { kind: "none" }
  /** It would leave the program broken, or could. */
  | { kind: "refused"; reason: string }
  /** `line` and `character` are where the name under the cursor starts. */
  | { kind: "edits"; name: string; line: number; character: number; locations: RenameLocation[] };

/**
 * Plan the rename of what the name at a position means: every place references
 * lists, or the reason why that would not keep the program working. An editor
 * asks first without a new name, and nothing is said about that then.
 */
export async function planRename(
  index: WorkspaceIndex, uri: string, line: number, character: number,
  protectedNames: ProtectedNames = new Set(), { newName, token, linesFollowFile = false }: { newName?: string; token?: CancellationToken; linesFollowFile?: boolean } = {},
): Promise<RenamePlan> {
  const written = nameAtCaret((await readDocument(index, uri))?.split("\n")[line] ?? "", character);
  if (!written) return { kind: "none" };
  const at = { line, character: written.start };
  const found = await occurrencesAt(index, uri, at, { inText: true, token });
  // On `this` the target is the class, which is not what is written there.
  if (!found || found.name !== written.name) {
    const reason = await reasonForNothing(index, uri, at, written.name, protectedNames);
    return reason === null ? { kind: "none" } : { kind: "refused", reason };
  }
  const locations = renameLocations(found);
  const reason = await refusal(index, found, locations, protectedNames, linesFollowFile) ??
    await otherFolderRefusal(index, found, newName) ??
    (newName === undefined || newName === found.name ? null : await newNameRefusal(index, found, newName, token));
  return reason === null ? { kind: "edits", name: found.name, ...at, locations } : { kind: "refused", reason };
}

function renameLocations({ name, declarations, uses }: Occurrences): RenameLocation[] {
  const { length } = name;
  const all = [
    ...declarations.map(({ uri, decl }) => ({ uri, ...writtenName(decl).start, length })),
    ...uses.map(({ uri, ref }) => ({ uri, ...ref.loc, length })),
  ];
  // A declaration can be recorded as a use of itself. Overlapping edits are
  // rejected by clients, or applied twice.
  return [...new Map(all.map(place => [`${place.uri}#${place.line}:${place.character}`, place])).values()];
}

/**
 * Build a LSP WorkspaceEdit from rename locations.
 *
 * Groups locations by URI and creates TextEdits for each.
 */
export function buildWorkspaceEdit(
  locations: RenameLocation[],
  newName: string,
): { changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>> } {
  const changes: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>> = {};

  for (const loc of locations) {
    if (!changes[loc.uri]) {
      changes[loc.uri] = [];
    }
    changes[loc.uri].push({
      range: {
        start: { line: loc.line, character: loc.character },
        end: { line: loc.line, character: loc.character + loc.length },
      },
      newText: newName,
    });
  }

  return { changes };
}
