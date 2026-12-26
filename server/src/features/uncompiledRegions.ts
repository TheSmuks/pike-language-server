/**
 * Source regions the preprocessor skips as far as one file can tell.
 *
 * The grammar splices every branch of a conditional into one stream, so a typo
 * in a branch nobody enables shows up as a parse error on a file that compiles.
 * Roxen's roxenloader.pike has one, under `#ifdef TRACE_DESTRUCT`.
 */

import type { Node } from 'web-tree-sitter';

export interface UncompiledRegion {
  /** Row of the directive that opens the region. */
  startRow: number;
  /** Row of the directive that closes it. */
  endRow: number;
  /** The macro that would enable the region; null for `#if 0`. */
  macro: string | null;
}

/**
 * Only `#if 0` and the first arm of `#ifdef NAME` qualify, with NAME neither
 * defined in this file nor predefined by Pike (`__NT__`, `__PIKE__`, …). Any
 * other condition counts as compiled, so its errors stay errors.
 */
export function uncompiledRegions(root: Node): UncompiledRegion[] {
  // One walk for both: a walk over a large file with errors takes 0.3 s.
  const found = root.descendantsOfType(['preproc_if', 'preproc_branch', 'preproc_endif', 'preproc_define']);
  const defined = new Set(
    found.filter((node) => node.type === 'preproc_define').map((node) => node.childForFieldName('name')?.text),
  );
  const regions: UncompiledRegion[] = [];
  const open: ({ startRow: number; macro: string | null } | undefined)[] = [];

  for (const node of found) {
    if (node.type === 'preproc_define') continue;
    if (node.type === 'preproc_if') {
      const macro = uncompiledUnless(node.text, defined);
      open.push(macro === undefined ? undefined : { startRow: node.startPosition.row, macro });
      continue;
    }
    const region = open.pop();
    if (region) regions.push({ ...region, endRow: node.startPosition.row });
    // Later arms count as compiled, but still need their `#endif`.
    if (node.type === 'preproc_branch') open.push(undefined);
  }
  return regions;
}

/** The macro a directive waits for, null for `#if 0`, undefined if it may be on. */
function uncompiledUnless(directive: string, defined: Set<string | undefined>): string | null | undefined {
  if (/^#\s*if\s+0\s*(\/[/*]|$)/.test(directive)) return null;
  const name = /^#\s*ifdef\s+(\w+)/.exec(directive)?.[1];
  if (!name || name.startsWith('__') || defined.has(name)) return undefined;
  return name;
}
