/**
 * The stable code of every diagnostic the server publishes (ADR 0052).
 *
 * A code names what is wrong, never where: the same message on two lines has
 * one code. Names, numbers and types in a message are parameters; the rest is
 * its family. Each code has a page, `docs/diagnostics/<code>.md`.
 */

import { DiagnosticSeverity, type Diagnostic } from "vscode-languageserver-types";

/** The pages are read on GitHub, where every client can open them. */
const PAGES = "https://github.com/TheSmuks/pike-language-server/blob/main/docs/diagnostics";

/**
 * Pike's messages by code. The patterns follow the format strings in the C
 * sources of Pike 8.0.1116, and `pike` printed every one of these families
 * (the pages have the programs). No message matches two codes.
 */
export const COMPILER_CODES: Readonly<Record<string, RegExp>> = {
  // Names
  "undefined-identifier": /^Undefined identifier /,
  "index-not-in-module": /^(?:Index '.*' not present in module|Error looking up '.*' in module|(?:Failed to|Couldn't) index (?:a )?module\b)/s,
  "no-such-inherit": /^No (?:inherit or surrounding class|such inherit) /,
  "not-in-local-scope": /^\S+ not defined in local scope\.$/,
  "unknown-reserved-symbol": /^Unknown reserved symbol /,
  "program-not-found": /^(?:Error finding program|Couldn't find program)/,
  "compilation-failed": /^(?:Compilation failed\.$|Cpp\(\) failed$|Cast ".*" to program failed in )/,
  "not-a-program": /^(?:Illegal program (?:pointer|identifier)|Inherit identifier is not a constant program|Not a valid program specifier|(?:Invalid|Unknown) program identifier)/,
  "object-as-type": /^Using object as program identifier\.$/,
  "module-not-found": /^(?:Module is neither mapping nor object|Couldn't find module to import|Error finding module to import)/,
  "include-not-found": /^Couldn't (?:find|read) include file/,
  "cyclic-dependency": /^Cannot inherit program in pass /,

  // Types
  "bad-assignment-type": /^Bad type in assignment\.$/,
  "bad-argument-type": /^Bad argument \d+ to /,
  "wrong-return-type": /^Wrong return type\.$/,
  "too-few-arguments": /^(?:Too few arguments to (?!macro )|Odd number of arguments to )/,
  "too-many-arguments": /^Too many arguments to /,
  "not-a-function": /^Attempt to call a non function value /,
  "illegal-index": /^Indexing on illegal type\.$/,
  "invalid-range": /^Invalid range operation\.$/,
  "bad-splice": /^Bad argument to splice operator\.$/,
  "automap-non-array": /^\[\*\] /,
  "foreach-type-mismatch": /^(?:Type mismatch for|Bad iterator type for) (?:index|value) in foreach\(\)\.$/,
  "foreach-maybe-array": /^Argument 1 to foreach\(\) is not always an array\.$/,
  "case-type-mismatch": /^(?:Type mismatch in case(?: range)?|Case value is not an enumerable type)\.$/,
  "callback-type-mismatch": /^Type mismatch for callback function /,
  "prototype-mismatch": /^Prototype doesn't match for function /,
  "multi-assignment-count": /^Argument count mismatch for multi-assignment\.$/,
  "invalid-soft-cast": /^Soft cast of .+ to .+ isn't a valid cast\.$/s,
  "redundant-soft-cast": /^Soft cast .*is a noop\.$/s,
  "unequal-replace": /^(?:Optimizer failure in replace\(\)|Replace must have equal-sized from and to arrays)\.$/,
  "bad-format-string": /^(?:Error in (?:sscanf )?format string|Unknown sscanf token|Expected \] in format string)/,
  // Only under `#pragma strict_types`
  "strict-assignment-type": /^An expression of type .+ cannot be assigned to a variable of type /s,
  "strict-argument-type": /^Type mismatch in argument \d+ to /,
  "indexing-mixed": /^Indexing mixed\.$/,

  // Expressions without a value
  "void-call": /^Calling a void expression\.$/,
  "void-assignment": /^Assigning a void expression\.$/,
  "void-index": /^Indexing a void expression\.$/,
  "void-return": /^Returning a void expression\./,
  "void-condition": /^(?:(?:\S+(?: - while)?\(\): )?Conditional expression is void|Conditional uses void expression)\.$/,
  "void-loop": /^foreach\(\): (?:Looping over a void expression|No expression to loop over)\.$/,
  "void-cast": /^(?:Casting a void expression|Soft cast to void\.)/,
  "void-variable": /^(?:Local variable .+ is void|Variables can't be of type void)\.$/,
  "return-without-value": /^Must return a value for a non-void function\.$/,

  // Declarations
  "unused-local": /^Unused local variable /,
  "unused-private": /^\S+ is private but not used anywhere\.$/,
  "deprecated": /^(?:Calling a deprecated value|Using deprecated .+ value)\.$/s,
  "deprecated-keyword": /^Keyword \w+ is deprecated in favour of /,
  "duplicate-definition": /^(?:Identifier .+ defined twice|Duplicate local variable |Duplicate nested labels|Variable .+ appears twice in argument list|Multiple definitions )/,
  "final-redefined": /^Illegal to redefine '?final'? /,
  "illegal-redefinition": /^(?:Illegal to redefine (?:a current variable|function|inherited|variable) |Attempt to override a non local variable )/,
  "variant-overridden": /^Over(?:riding|loading) variant function /,
  "missing-definition": /^Missing definition for local function /,
  "missing-argument-name": /^Missing name for argument \d+\.$/,
  "argument-after-rest": /^Can't define more (?:arguments|variables) after \.\.\.$/,
  "missing-accessor": /^Variable .+ lacks a (?:getter|setter)\.$/,
  "modifier-mismatch": /^Modifier mismatch for variable /,
  "misused-extern": /^(?:Extern declared|Invalid extern declared) /,

  // Constants
  "not-constant": /^(?:Constant|Enum) definition is not constant\.$/,
  "constant-evaluation-failed": /^(?:Error evaluating constant|Failed to evaluate constant expression|Expected constant expression|Error in enum definition)\.$/,
  "division-by-zero": /^Divide by constant 0$/,

  // Statements
  "outside-loop-or-switch": /^(?:Case|Default|Break|Continue) outside /,
  "no-such-label": /^(?:No surrounding statement labeled |Cannot continue the non-loop statement )/,
  "duplicate-case": /^Duplicate (?:case label|switch default)\.$/,
  "case-not-constant": /^Case label isn't constant\.$/,
  "illegal-lvalue": /^Illegal lvalue\.$/,
  "suspicious-range": /^(?:Range end is negative|Range is always empty|Redundant range operator)\.$/,

  // Syntax
  "syntax-error": /^syntax error/,
  "missing-token": /^(?:Missing '[^']*'(?: in do-while loop)?|Expected '[^']*'(?: after default)?)\.$/,
  "unexpected-end-of-file": /^Unexpected end of file/,
  "reserved-word": /^(?:.+ is a reserved word|.+ will soon be a reserved keyword)\.$/,
  "else-without-if": /^else without if\.$/,
  "dots-mismatch": /^(?:Elipsis|Range indicator) \(.*\) (?:where|expected)/,
  "unterminated-literal": /^(?:Newline in (?:string|char)|End of file in (?:string|character constant)|Missing end quote in character constant|Unterminated string constant)\.$/,
  "unterminated-comment": /^End of file in comment\.$/,
  "empty-character-constant": /^Zero-length character constant\.$/,
  "illegal-character": /^Illegal (?:character |` identifier)/,
  "invalid-digits": /^(?:Illegal octal digit |. is not a valid octal digit|Too few hex digits in |Too large character value in escape)/,
  "merge-conflict": /^Merge conflict detected\.$/,

  // Preprocessor
  "unbalanced-conditional": /^(?:Unmatched #|End of file while searching for #endif)/,
  "unknown-directive": /^(?:Unknown preprocessor directive|Invalid preprocessor directive character )/,
  "unknown-pragma": /^Unknown #pragma directive\.$/,
  "malformed-directive": /^(?:#ifn?def what\?|Define what\?|Undefine what\?|What charset\?|Expected file to include|Expecting '>' in include|Syntax error in #if|Missing '\.' in #pike|#charset directive inside )/,
  "unknown-charset": /^Unknown character encoding /,
  "macro-arguments": /^(?:Too few arguments to macro |Wrong number of arguments to macro|Missing \) in the macro |End of file in macro call)/,
  "malformed-macro-definition": /^(?:Expecting comma in macro definition|Expected argument for macro|Missing \) in macro definition|Expected \) after \.\.\.|Too many arguments in macro definition)/,
  // `#error text` and `#warning text`: Pike prints the quoted text and nothing else.
  "message-directive": /^".*"$/s,
};

/**
 * Lines Pike adds to the message before them, as messages of their own. They
 * have that message's code. `Expected:`, `Got     :` and `Function type:` are
 * joined to it earlier, in Common.pike.
 */
export const CONTINUATION_CODES: Readonly<Record<string, RegExp>> = {
  "index-not-in-module": /^Indexed module was: /,
  "illegal-index": /^Index   : /,
  "missing-token": /^Opening '.' was here\.$/,
  "cyclic-dependency": /^\(You probably have a cyclic symbol dependency/,
  "not-constant": /^Pass2: Constant disappeared!$/,
  "constant-evaluation-failed": /^Error in (?:constant|enum) definition\.$/,
};

/** What the server itself says: its lint rules and its notices. */
export const SERVER_CODES = [
  "unused-parameter", "unreachable-code", "missing-return",
  "roxen-name", "too-many-problems", "diagnostics-pending", "compile-timeout",
] as const;

/** Messages of no known family. */
export const GENERIC_CODES = ["pike-error", "pike-warning"] as const;

export type ServerCode = (typeof SERVER_CODES)[number];

/** Every code there is, sorted. */
export const DIAGNOSTIC_CODES: readonly string[] =
  [...Object.keys(COMPILER_CODES), ...SERVER_CODES, ...GENERIC_CODES].sort();

const PATTERNS = [...Object.entries(COMPILER_CODES), ...Object.entries(CONTINUATION_CODES)];

/** The code of a message of the Pike compiler. */
export function compilerCode(message: string, severity: "error" | "warning" | "information"): string {
  const text = message.trim(); // Some of Pike's messages end in a newline.
  const family = PATTERNS.find(([, pattern]) => pattern.test(text));
  if (family) return family[0];
  return severity === "error" ? "pike-error" : "pike-warning";
}

/** Where a code is explained. */
export function diagnosticPage(code: string): string {
  return `${PAGES}/${code}.md`;
}

/** The diagnostic with the link to the page of its code. */
export function withPage(diagnostic: Diagnostic): Diagnostic {
  if (typeof diagnostic.code !== "string") return diagnostic;
  return { ...diagnostic, codeDescription: { href: diagnosticPage(diagnostic.code) } };
}
