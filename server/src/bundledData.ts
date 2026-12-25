/**
 * The indexes that are part of the server, each read once.
 *
 * The esbuild builds put them beside the bundle (`--loader:.json=file`) and an
 * import gives the name of the file. As a part of the bundle, 3 MB of object
 * literals stayed in memory as source, and V8 took 16 MB outside its heap to
 * compile them, which the system got back or not by what was allocated next.
 */

import { readFileSync } from "node:fs";
import predefAutodocFile from "./data/predef-autodoc.json";
import predefBuiltinFile from "./data/predef-builtin-index.json";
import roxenFile from "./data/roxen-index.json";
import stdlibAutodocFile from "./data/stdlib-autodoc.json";
import type { StdlibAutodocIndex } from "./util/staticDataValidation";

/** Bun gives the value itself, in the tests and in the single-file programs. */
function valueOf(file: unknown): unknown {
  if (typeof file !== "string") return file;
  return JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
}

export const predefAutodoc = valueOf(predefAutodocFile);
export const predefBuiltins = valueOf(predefBuiltinFile);
export const roxenIndex = valueOf(roxenFile);
export const stdlibAutodoc = valueOf(stdlibAutodocFile) as StdlibAutodocIndex;
