/**
 * The names that Pike gives every program with add_constant(): `write`,
 * `search`, `Iterator`. A module on the module path does not hide one, seen
 * with 8.0.1116 and 8.0.1956: beside a `write.pike`, `write("a")` still writes.
 * What the program declares, inherits or imports does, and so does `.write`.
 */

import { predefBuiltins } from "../bundledData";
import { validatePredefBuiltinIndexOrEmpty } from "../util/staticDataValidation";

/** In `indices(all_constants())` of these versions, and not in Pike's documentation, which the index is made from. Only 8.0.1956 has strftime and strptime. */
const UNDOCUMENTED = [
  "CompilerEnvironment", "DefaultCompilerEnvironment", "Iterator", "Reporter", "__master_cookie", "__null_program",
  "__placeholder_object", "_disable_threads", "_static_modules", "bool", "false", "sprintf_args", "sprintf_format",
  "sprintf_result", "strftime", "strict_sprintf_format", "strptime", "thread_create", "true",
];

export const builtinNames: ReadonlySet<string> = new Set([...Object.keys(validatePredefBuiltinIndexOrEmpty(predefBuiltins)), ...UNDOCUMENTED]);
