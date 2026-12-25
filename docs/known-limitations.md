# Known limitations

One line per limitation, each with its issue. A defect belongs in the issue
tracker, not here: fix it, or file it and add the line. Remove the line with the
fix: CI fails a pull request that closes a listed issue and keeps its line. A
daily run reports issues that were closed by hand
(`scripts/check-known-limitations.ts`).

- Go to Definition has no answer for symbols implemented in C: [#228](https://github.com/TheSmuks/pike-language-server/issues/228)
- A module that exists in two module directories resolves to the first one only: [#229](https://github.com/TheSmuks/pike-language-server/issues/229)
- Compiler messages that name no symbol are placed on the first token of the line: [#230](https://github.com/TheSmuks/pike-language-server/issues/230)
- A keystroke reparses the whole file (~130 ms at 14,000 lines): [#261](https://github.com/TheSmuks/pike-language-server/issues/261)
- The first outgoing calls or workspace symbol request indexes the whole workspace (about 5 s on Roxen): [#246](https://github.com/TheSmuks/pike-language-server/issues/246)
- After an edit to a header that is included through another header, names from it keep their old position: [#251](https://github.com/TheSmuks/pike-language-server/issues/251)
- A `#define` inside a function body is not found outside that block: [#253](https://github.com/TheSmuks/pike-language-server/issues/253)
- Hover, completion and Go to Definition answer nothing for members of a receiver that has no declared type, no value with a type assigned above in the same function and no `@decl` (`object o`, `mapping args`): [#313](https://github.com/TheSmuks/pike-language-server/issues/313)
- Hover and Go to Definition answer nothing for an operator function (``predef::`+``, `` `->``): [#323](https://github.com/TheSmuks/pike-language-server/issues/323)
- `format.operatorSpacing` (off by default) can damage code: `return 1` becomes `return1`, and spaces in strings are removed: [#325](https://github.com/TheSmuks/pike-language-server/issues/325)
- Members that come through an inherited constant or typedef (`constant Alias = Second; inherit Alias;`) have no answer: [#264](https://github.com/TheSmuks/pike-language-server/issues/264)
- Completion inside a class that inherits an imported name can offer the members of another import's class, and does not offer inherited members as bare names when the program is a file of the import's directory: [#265](https://github.com/TheSmuks/pike-language-server/issues/265)
- Names bind to imports and classes in an inactive `#if` branch: [#324](https://github.com/TheSmuks/pike-language-server/issues/324)
- A macro in the path of an `import` or `inherit` (`#define A X`, `import A;`) is not expanded: [#269](https://github.com/TheSmuks/pike-language-server/issues/269)
- `inherit Dir;` of a directory module gives the names of its `module.pmod`, which Pike rejects: [#271](https://github.com/TheSmuks/pike-language-server/issues/271)
- Go to Definition opens a `private` member through `->`, which Pike does not reach: [#310](https://github.com/TheSmuks/pike-language-server/issues/310)
- References on a function that Roxen registers under another name (`roxen_perror`, used as `werror`) leave those uses out: [#316](https://github.com/TheSmuks/pike-language-server/issues/316)
- Rename accepts a new name with letters that Pike reads only with a `#charset` directive, such as `größe`: [#386](https://github.com/TheSmuks/pike-language-server/issues/386)
- Rename does not see a member that is named only by a string passed on to other code: [#377](https://github.com/TheSmuks/pike-language-server/issues/377)
- A file created during the session is not found by the files that already named it in an `inherit` or `#include`: [#372](https://github.com/TheSmuks/pike-language-server/issues/372)
- Names in an `#elif` condition have no hover, definition or references: [tree-sitter-pike#29](https://github.com/TheSmuks/tree-sitter-pike/issues/29)
- "Extract to variable" declares `mixed` when it does not know the type, which draws warnings under `#pragma strict_types`: [#308](https://github.com/TheSmuks/pike-language-server/issues/308)
- "Extract to variable" can change a program in which the extracted call replaces the object it is called on, or the variable it is assigned into: [#309](https://github.com/TheSmuks/pike-language-server/issues/309)
- Unfinished text such as `class a h` can crash the Pike compiler. The server starts it again, and the messages of that moment are missing: [#349](https://github.com/TheSmuks/pike-language-server/issues/349)
- Pike's backtrace for some unfinished text appears in the log as an error of the server: [#348](https://github.com/TheSmuks/pike-language-server/issues/348)
- Completion of a plain name does not offer the names of an inherited file (`inherit "b";`): [#364](https://github.com/TheSmuks/pike-language-server/issues/364)
- Completion does not offer the modules of an imported folder that has no `module.pmod`: [#352](https://github.com/TheSmuks/pike-language-server/issues/352)
