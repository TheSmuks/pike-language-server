/**
 * Members that Pike or its library calls by name, checked with 8.0.1116.
 *
 * No use of them is in the source, so a rename has nothing to edit and the
 * program fails: "Iterator object lacks index()."
 */

import type { Declaration } from "./symbolTable";
import type { OverrideFamily } from "./overrideFamily";
import { isProgram, type SourceFile } from "./programPaths";
import { declarationsNamed } from "./tableLookup";

/**
 * The LFUN list of 8.0.1116's program.h, what its C code calls by name, and
 * what later versions added. Each class has its own; a `create` does not
 * override the inherited one, which runs for `::create()` only.
 */
const LANGUAGE_FUNCTIONS: ReadonlySet<string> = new Set([
  "create", "destroy", "cast", "_destruct", "_sizeof", "_indices", "_values", "_is_type", "_sprintf", "_equal",
  "_m_delete", "_get_iterator", "_search", "_types", "_serialize", "_deserialize", "_size_object", "_random",
  "_sqrt", "_encode", "_decode", "__INIT", "__create__", "__hash",
  "_iterator_next", "_iterator_index", "_iterator_value",
]);

/** Functions of objects that a program hands to the library. A subclass overrides them like any other. */
const LIBRARY_FUNCTIONS: ReadonlySet<string> = new Set([
  // Standards.JSON.encode()
  "encode_json",
  // The codec of encode_value() and decode_value().
  "nameof", "objectof", "functionof", "programof", "encode_object", "decode_object",
  // The handler of compile() and compile_string().
  "compile_error", "compile_warning", "compile_exception", "get_default_module", "get_predefines", "resolv",
  "handle_import", "handle_inherit", "handle_include", "read_include",
]);

/** What foreach() calls on an iterator. */
const ITERATOR_FUNCTIONS: ReadonlySet<string> = new Set(["index", "value", "next", "first"]);
/** What it asks an iterator first, so only a class that has it is one. */
const ITERATOR_ENDS = "`!";

/** Is it no override when a subclass declares the name again? */
export function isOwnToEachClass(name: string): boolean {
  return LANGUAGE_FUNCTIONS.has(name);
}

/** Does Pike look one of these up by its name? */
export function isCalledByPike(files: readonly SourceFile[], { declarations, ancestors }: Pick<OverrideFamily, "declarations" | "ancestors">): boolean {
  return declarations.some(({ uri, decl }) => {
    const table = files.find(file => file.uri === uri)?.table;
    const scope = table?.scopeById.get(decl.scopeId);
    if (!table || !isProgram(scope)) return false;
    if (LANGUAGE_FUNCTIONS.has(decl.name)) return true;
    if (!isFunction(decl)) return false;
    if (scope?.kind === "file" && decl.name === "main") return !uri.endsWith(".pmod");
    if (LIBRARY_FUNCTIONS.has(decl.name)) return true;
    if (!ITERATOR_FUNCTIONS.has(decl.name)) return false;
    // In this file, or in what it inherits: a base class can leave the end to its subclass.
    return [table, ...[...ancestors.values()].map(({ file }) => file.table)].some(each => declarationsNamed(each, ITERATOR_ENDS).length > 0);
  });
}

const isFunction = ({ kind }: Declaration): boolean => kind === "function" || kind === "method";
