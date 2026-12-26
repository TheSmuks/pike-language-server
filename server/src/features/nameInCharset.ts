/**
 * Can Pike read a name in the files it is to be written in (#386)?
 *
 * Without `#charset`, Pike takes each byte for a character. `länge` survives
 * that in a UTF-8 file, because the bytes of its `ä` happen to be letters of
 * ISO-8859-1 as well; `größe` does not. A file with `#charset utf-8` reads the
 * same bytes as one letter, so two files can also read one name as two.
 */

import { readFile } from "node:fs/promises";
import type { Location } from "./symbolTable";
import { readDocument } from "./accessResolver";
import type { Occurrences } from "./occurrences";
import { placeOfUse } from "./renameRefusal";
import type { WorkspaceIndex } from "./workspaceIndex";
import { declaredCharset, decodeSource } from "../util/sourceDecoder";
import { uriToPath } from "../util/uri";

/** Letters of ISO-8859-1 that Pike 8.0 takes in a name; all beyond them it takes too. */
const PIKE_NAME = /^[\w\xa0\xa2-\xa5\xa7\xa9\xaa\xae\xb0\xb2\xb3\xb5\xb6\xb9\xba\xbc-\xbe\xc0-\xd6\xd8-\xf6\xf8-\u{10ffff}]+$/u;

export async function charsetRefusal(index: WorkspaceIndex, { declarations, uses }: Occurrences, newName: string): Promise<string | null> {
  if (/^\w*$/.test(newName)) return null;
  const edited = new Map<string, Location>([
    ...uses.map(({ uri, ref }) => [uri, ref.loc] as const),
    ...declarations.map(({ uri, decl }) => [uri, decl.nameRange.start] as const),
  ]);
  let first: { place: string; name: string } | null = null;
  for (const [uri, loc] of edited) {
    const place = placeOfUse(index, uri, loc);
    const charset = declaredCharset(await readDocument(index, uri) ?? "");
    const name = nameAsRead(newName, charset, await bytesOnDisk(uri));
    const cause = charset === null ? 'has no "#charset utf-8"' : `has "#charset ${charset}"`;
    if (name === null || !PIKE_NAME.test(name)) return `The file of ${place} ${cause}, and Pike cannot read "${newName}" there. Choose another name.`;
    first ??= { place, name };
    if (first.name !== name) return `The file of ${place} ${cause}, and Pike reads "${newName}" as another name there than at ${first.place}. Choose another name.`;
  }
  return null;
}

/**
 * What Pike makes of a name that the editor writes into a file. An editor
 * keeps UTF-8 as it is, and new or plain files too; any other file it can
 * only show rightly in the charset that Pike reads. Null when that has no
 * such letter, or it is not known.
 */
function nameAsRead(name: string, charset: string | null, disk: Buffer): string | null {
  if (charset === "utf-8" || charset === "utf8") return name;
  if (!isUtf8(disk)) return isLatin1(charset) && !/[^\0-\xff]/.test(name) ? name : null;
  const bytes = Buffer.from(name, "utf-8");
  // Not by a TextDecoder: what that calls ISO-8859-1 is windows-1252.
  if (isLatin1(charset)) return bytes.toString("latin1");
  const { text, declaredButUnsupported } = decodeSource(Buffer.concat([Buffer.from(`#charset ${charset}\n`), bytes]));
  return declaredButUnsupported === undefined ? text.slice(text.indexOf("\n") + 1) : null;
}

const isLatin1 = (charset: string | null): boolean => charset === null || charset === "iso-8859-1" || charset === "latin1";

function isUtf8(bytes: Buffer): boolean {
  return Buffer.from(bytes.toString("utf-8"), "utf-8").equals(bytes);
}

async function bytesOnDisk(uri: string): Promise<Buffer> {
  try {
    return await readFile(uriToPath(uri));
  } catch {
    // Not saved yet: the editor writes a new file as UTF-8.
    return Buffer.alloc(0);
  }
}
