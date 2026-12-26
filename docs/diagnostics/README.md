# Diagnostic codes

<!-- Written by scripts/diagnostics-index.ts from the pages. Do not edit. -->

Every diagnostic of the Pike language server has a code. It names the kind of
problem and stays the same wherever the problem occurs. Editors show it beside
the message, and link it to its page.

To switch one off or change its severity, use the setting
`pike.languageServer.diagnosticSeverity` (initialization option
`diagnosticSeverity`), for example `{ "unused-parameter": "off" }`. To
suppress it in one place, write a comment on a line of its own, or choose one of
the two "Suppress" quick fixes, which write it:

```pike
// pike-lsp: ignore-next-line unused-local
// pike-lsp: ignore-file unused-parameter, missing-return
```

| Code | Message, for example | Meaning |
|---|---|---|
| [argument-after-rest](./argument-after-rest.md) | `` Can't define more arguments after ... `` | `...` takes all remaining arguments, so nothing can follow it. |
| [automap-non-array](./automap-non-array.md) | `` [*] on non-array. `` | `[*]` works on each element of an array, and the value is not one. |
| [bad-argument-type](./bad-argument-type.md) | `` Bad argument 1 to double_it. `` | The function does not take a value of this type at this place. |
| [bad-assignment-type](./bad-assignment-type.md) | `` Bad type in assignment. `` | The value can never have the type of the variable. |
| [bad-format-string](./bad-format-string.md) | `` Error in format string, z is not a format. `` | The format string of `sprintf`, `write`, `sscanf` or a relative has a code Pike does not know. |
| [bad-splice](./bad-splice.md) | `` Bad argument to splice operator. `` | `@` turns an array into arguments, and the value is not an array. |
| [callback-type-mismatch](./callback-type-mismatch.md) | `` Type mismatch for callback function _sizeof: `` | Pike calls this function itself, such as `_sizeof` or `_sprintf`, and expects another type. |
| [case-not-constant](./case-not-constant.md) | `` Case label isn't constant. `` | The value after `case` is not known at compile time. |
| [case-type-mismatch](./case-type-mismatch.md) | `` Type mismatch in case. `` | The value of a `case` can never be equal to the value of the `switch`, because their types differ. |
| [compilation-failed](./compilation-failed.md) | `` Compilation failed. `` | A file that this one inherits or uses was found, but has errors of its own. |
| [compile-timeout](./compile-timeout.md) |  | Pike did not finish compiling the file in time, so its errors are not shown. |
| [constant-evaluation-failed](./constant-evaluation-failed.md) | `` Error evaluating constant. `` | Pike computes a `constant` while it compiles, and the computation failed. |
| [cyclic-dependency](./cyclic-dependency.md) | `` Cannot inherit program in pass 1 which is only a placeholder. `` | Two classes need each other before either is complete, or a class inherits itself. |
| [deprecated](./deprecated.md) | `` Calling a deprecated value. `` | The symbol is marked `__deprecated__`: its author wants you to use something else. |
| [deprecated-keyword](./deprecated-keyword.md) | `` Keyword static is deprecated in favour of 'protected'. `` | Pike 8 renamed two modifiers: `static` to `protected` and `nomask` to `final`. |
| [diagnostics-pending](./diagnostics-pending.md) |  | Pike is still compiling the file. |
| [division-by-zero](./division-by-zero.md) | `` Divide by constant 0 `` | The divisor of `/` or `%` is the constant 0. |
| [dots-mismatch](./dots-mismatch.md) | `` Range indicator ('..') where elipsis ('...') expected. `` | Pike has `..` for ranges, as in `int(1..9)`, and `...` for any number of arguments. |
| [duplicate-case](./duplicate-case.md) | `` Duplicate case label. `` | Two `case` labels have the same value, or a `switch` has two `default` labels. |
| [duplicate-definition](./duplicate-definition.md) | `` Identifier count defined twice. `` | The name, or the label, is defined twice in one scope. |
| [else-without-if](./else-without-if.md) | `` else without if. `` | An `else` has no `if` directly before it. |
| [empty-character-constant](./empty-character-constant.md) | `` Zero-length character constant. `` | `''` holds no character. |
| [file-not-compiled](./file-not-compiled.md) |  | Pike said nothing about this text, so mistakes that only the compiler finds are not shown. |
| [file-not-parsed](./file-not-parsed.md) |  | The server cannot read the file, so completion, hover, the outline and the like have no answers for it. |
| [final-redefined](./final-redefined.md) | `` Illegal to redefine 'final' function size. `` | A class defines a symbol that the class it inherits marks `final`. |
| [foreach-maybe-array](./foreach-maybe-array.md) | `` Argument 1 to foreach() is not always an array. `` | Under `#pragma strict_types`: the value may be something else than an array when the loop starts. |
| [foreach-type-mismatch](./foreach-type-mismatch.md) | `` Type mismatch for index in foreach(). `` | The loop variable cannot hold the index or the value it is given. |
| [illegal-character](./illegal-character.md) | `` Illegal character '$' (0x24) `` | The character has no meaning in Pike outside strings and comments. |
| [illegal-index](./illegal-index.md) | `` Indexing on illegal type. `` | The value cannot be indexed, or not with an index of this type. |
| [illegal-lvalue](./illegal-lvalue.md) | `` Illegal lvalue. `` | What stands on the left of `=`, or beside `++`, cannot be assigned to. |
| [illegal-redefinition](./illegal-redefinition.md) | `` Illegal to redefine inherited variable size with different type. `` | A symbol is redefined as another kind of thing: a variable as a constant, an inherited function as a variable, a variable with another type. |
| [include-not-found](./include-not-found.md) | `` Couldn't find include file. `` | The file of an `#include` was not found or cannot be read. |
| [index-not-in-module](./index-not-in-module.md) | `` Index 'flaten' not present in module Array. `` | The module exists, but it has no member with this name. |
| [indexing-mixed](./indexing-mixed.md) | `` Indexing mixed. `` | Under `#pragma strict_types`: nothing is known about the value that is indexed. |
| [invalid-digits](./invalid-digits.md) | `` Illegal octal digit '8'. `` | A digit does not fit the number or the escape it stands in: 8 or 9 in an octal number, or too few hexadecimal digits after `\u`. |
| [invalid-range](./invalid-range.md) | `` Invalid range operation. `` | `[a..b]` works on strings, arrays and objects with a range operator, not on this value. |
| [invalid-soft-cast](./invalid-soft-cast.md) | `` Soft cast of int to string isn't a valid cast. `` | `[type] value` only tells the compiler a type, and the value can never have it. |
| [macro-arguments](./macro-arguments.md) | `` Too few arguments to macro ADD, expected 2. `` | A macro is used with another number of arguments than it is defined with, or its closing parenthesis is missing. |
| [malformed-directive](./malformed-directive.md) | `` #ifdef what? `` | A part of the directive is missing, or stands in a wrong place. |
| [malformed-macro-definition](./malformed-macro-definition.md) | `` Expecting comma in macro definition. `` | The arguments of a `#define` are not a list of names separated by commas. |
| [merge-conflict](./merge-conflict.md) | `` Merge conflict detected. `` | The markers of an unfinished merge are still in the file. |
| [message-directive](./message-directive.md) | `` "This module is experimental" `` | The file itself says this with `#error` or `#warning`. |
| [missing-accessor](./missing-accessor.md) | `` Variable size lacks a setter. `` | A getter is written to and has no setter, or a setter is read and has no getter. |
| [missing-argument-name](./missing-argument-name.md) | `` Missing name for argument 0. `` | An argument of a function with a body has a type and no name. |
| [missing-definition](./missing-definition.md) | `` Missing definition for local function step. `` | A `private` function is declared without a body, and no body follows. |
| [missing-return](./missing-return.md) | `` Function 'size' declares return type 'int' but contains no return statement `` | The function declares a type and has no `return`. |
| [missing-token](./missing-token.md) | `` Missing ')'. `` | A `;`, a bracket or another token is missing. |
| [misused-extern](./misused-extern.md) | `` Extern declared variable has initializer. `` | `extern` says that an inheriting class defines the symbol, so it cannot have a value or a body here. |
| [modifier-mismatch](./modifier-mismatch.md) | `` Modifier mismatch for variable size. `` | The getter and the setter of one variable have different modifiers. |
| [module-not-found](./module-not-found.md) | `` Module is neither mapping nor object `` | `import` names something that is not a module, or that Pike does not find. |
| [multi-assignment-count](./multi-assignment-count.md) | `` Argument count mismatch for multi-assignment. `` | The number of variables and of values in `[a, b] = ({ ... })` differ. |
| [no-such-inherit](./no-such-inherit.md) | `` No inherit or surrounding class Base. `` | The name before `::` is neither something this class inherits nor a class around it. |
| [no-such-label](./no-such-label.md) | `` No surrounding statement labeled outer. `` | `break` or `continue` names a label that no statement around it has. |
| [not-a-function](./not-a-function.md) | `` Attempt to call a non function value local variable. `` | The value before `(` is not a function, a class or anything else that can be called. |
| [not-a-program](./not-a-program.md) | `` Illegal program pointer. `` | A class is expected here, for `inherit` or as a type, and the expression is something else. |
| [not-constant](./not-constant.md) | `` Constant definition is not constant. `` | The value of a `constant` or an `enum` depends on something known only when the program runs. |
| [not-in-local-scope](./not-in-local-scope.md) | `` step not defined in local scope. `` | `local::name` looks only in the class itself, and the class does not have the name. |
| [object-as-type](./object-as-type.md) | `` Using object as program identifier. `` | An object stands where a type is expected. |
| [outside-loop-or-switch](./outside-loop-or-switch.md) | `` Break outside loop or switch. `` | `break`, `continue`, `case` or `default` stands where there is no loop or `switch` around it. |
| [pike-error](./pike-error.md) | `` Assertion failed: one is smaller `` | An error whose message belongs to no family the server knows. |
| [pike-warning](./pike-warning.md) |  | A warning whose message belongs to no family the server knows. |
| [program-not-found](./program-not-found.md) | `` Error finding program `` | The file named by a string, as in `inherit "file.pike"`, was not found. |
| [prototype-mismatch](./prototype-mismatch.md) | `` Prototype doesn't match for function size. `` | The function is declared twice with different types: once without a body, once with it. |
| [redundant-soft-cast](./redundant-soft-cast.md) | `` Soft cast to int is a noop. `` | `[type] value` names the type the value already has. |
| [reserved-word](./reserved-word.md) | `` class is a reserved word. `` | A keyword stands where a name is expected. |
| [return-without-value](./return-without-value.md) | `` Must return a value for a non-void function. `` | The function declares a type, and `return;` gives no value. |
| [roxen-name](./roxen-name.md) |  | The line uses a name that Roxen provides when the module runs, such as `Roxen` or `RXML`. |
| [strict-argument-type](./strict-argument-type.md) | `` Type mismatch in argument 1 to double_it. `` | Under `#pragma strict_types`: the argument may have another type than the function takes. |
| [strict-assignment-type](./strict-assignment-type.md) | `` An expression of type mixed cannot be assigned to a variable of type int. `` | Under `#pragma strict_types`: the value may have another type than the variable. |
| [suspicious-range](./suspicious-range.md) | `` Range end is negative. `` | The range always gives an empty or an unchanged value. |
| [syntax-error](./syntax-error.md) | `` syntax error, unexpected TOK_RETURN, expecting TOK_LEX_EOF or ';' `` | The text is not Pike at this place. `TOK_` names in the message are kinds of tokens: `TOK_IDENTIFIER` is a name, `TOK_LEX_EOF` the end of the file. |
| [too-few-arguments](./too-few-arguments.md) | `` Too few arguments to add (got 1). `` | A required argument is missing. |
| [too-many-arguments](./too-many-arguments.md) | `` Too many arguments to double_it (expected 1 arguments). `` | The function takes fewer arguments than the call has. |
| [too-many-problems](./too-many-problems.md) |  | The file has more problems than the server shows. |
| [unbalanced-conditional](./unbalanced-conditional.md) | `` End of file while searching for #endif. `` | An `#if` has no `#endif`, or an `#endif`, `#else` or `#elif` has no `#if`. |
| [undefined-identifier](./undefined-identifier.md) | `` Undefined identifier coutner. `` | The name is not declared here, not inherited, and not known to Pike. |
| [unequal-replace](./unequal-replace.md) | `` Optimizer failure in replace(). `` | `replace(text, from, to)` with two arrays replaces each string of the first by the one at the same place in the second, so both need the same size. |
| [unexpected-end-of-file](./unexpected-end-of-file.md) | `` Unexpected end of file. `` | The file ends where a statement or a declaration should still come. |
| [unknown-charset](./unknown-charset.md) | `` Unknown character encoding utf-99 `` | `#charset` names an encoding Pike does not know. |
| [unknown-directive](./unknown-directive.md) | `` Unknown preprocessor directive inculde. `` | Pike has no preprocessor directive with this name. |
| [unknown-pragma](./unknown-pragma.md) | `` Unknown #pragma directive. `` | Pike has no `#pragma` with this name and ignores it. |
| [unknown-reserved-symbol](./unknown-reserved-symbol.md) | `` Unknown reserved symbol __size__. `` | Names that begin and end with two underscores belong to Pike, and Pike has none called this. |
| [unreachable-code](./unreachable-code.md) | `` Unreachable code `` | The statement stands after a `return`, `break` or `continue` in the same block, so it never runs. |
| [unterminated-comment](./unterminated-comment.md) | `` End of file in comment. `` | A `/*` comment has no `*/`. |
| [unterminated-literal](./unterminated-literal.md) | `` Newline in string. `` | A string or character has no closing quote on its line. |
| [unused-local](./unused-local.md) | `` Unused local variable leftover. `` | A local variable is declared and never used. |
| [unused-parameter](./unused-parameter.md) | `` Parameter 'value' is unused `` | The function never uses this argument. |
| [unused-private](./unused-private.md) | `` leftover is private but not used anywhere. `` | Nothing outside the class can use a `private` symbol, and nothing inside does. |
| [unused-suppression](./unused-suppression.md) |  | A comment that suppresses a code has nothing to suppress, or names a code that does not exist. |
| [variant-overridden](./variant-overridden.md) | `` Overriding variant function size() with non-variant in the same class. `` | A function marked `variant` and one that is not have the same name. |
| [void-assignment](./void-assignment.md) | `` Assigning a void expression. `` | The expression on the right has no value, because the function returns `void`. |
| [void-call](./void-call.md) | `` Calling a void expression. `` | What is called has no value: here it is the result of a function that returns `void`. |
| [void-cast](./void-cast.md) | `` Casting a void expression `` | There is no value to cast, or the cast is to `void`. |
| [void-condition](./void-condition.md) | `` Conditional expression is void. `` | The condition has no value, because the function returns `void`. |
| [void-index](./void-index.md) | `` Indexing a void expression. `` | The expression before `[`, `->` or `.` has no value, because the function returns `void`. |
| [void-loop](./void-loop.md) | `` foreach(): Looping over a void expression. `` | `foreach` has nothing to loop over, because the function returns `void`. |
| [void-return](./void-return.md) | `` Returning a void expression. Converted to zero. `` | The function returns the result of a `void` function. |
| [void-variable](./void-variable.md) | `` Variables can't be of type void. `` | A variable has the type `void`, which has no values. |
| [wrong-return-type](./wrong-return-type.md) | `` Wrong return type. `` | The value after `return` does not have the type the function declares. |
