# Known limitations

One line per limitation, each with its issue. A defect belongs in the issue
tracker, not here: fix it, or file it and add the line. Remove the line with the
fix.

- Go to Definition has no answer for symbols implemented in C: [#228](https://github.com/TheSmuks/pike-language-server/issues/228)
- A module that exists in two module directories resolves to the first one only: [#229](https://github.com/TheSmuks/pike-language-server/issues/229)
- Compiler messages that name no symbol are placed on the first token of the line: [#230](https://github.com/TheSmuks/pike-language-server/issues/230)
- A keystroke reparses the whole file (~130 ms at 14,000 lines): [#261](https://github.com/TheSmuks/pike-language-server/issues/261)
- The first outgoing calls or workspace symbol request indexes the whole workspace (about 5 s on Roxen): [#246](https://github.com/TheSmuks/pike-language-server/issues/246)
- After an edit to a header that is included through another header, names from it keep their old position: [#251](https://github.com/TheSmuks/pike-language-server/issues/251)
- A `#define` inside a function body is not found outside that block: [#253](https://github.com/TheSmuks/pike-language-server/issues/253)
- Runtime type inference always answers `mixed`: [#233](https://github.com/TheSmuks/pike-language-server/issues/233)
- `inherit "/master"` resolves to nothing: [#234](https://github.com/TheSmuks/pike-language-server/issues/234)
- Hover and completion answer nothing for members of an untyped receiver: [#235](https://github.com/TheSmuks/pike-language-server/issues/235)
- Hover and Go to Definition answer nothing for a `predef::` operator: [#237](https://github.com/TheSmuks/pike-language-server/issues/237)
- Completion offers nothing after a dot inside `#if constant(…)`: [#238](https://github.com/TheSmuks/pike-language-server/issues/238)
- `format.operatorSpacing` (off by default) can damage `#define` lines: [pike-fmt#30](https://github.com/TheSmuks/pike-fmt/issues/30)
- Members that come through an inherited constant or typedef (`constant Alias = Second; inherit Alias;`) have no answer: [#264](https://github.com/TheSmuks/pike-language-server/issues/264)
- Completion inside a class that inherits an imported name can offer the members of another import's class, and does not offer inherited members as bare names when the program is a file of the import's directory: [#265](https://github.com/TheSmuks/pike-language-server/issues/265)
- Names bind to imports and classes in an inactive `#if` branch: [#268](https://github.com/TheSmuks/pike-language-server/issues/268)
- A macro in the path of an `import` or `inherit` (`#define A X`, `import A;`) is not expanded: [#269](https://github.com/TheSmuks/pike-language-server/issues/269)
- Completion offers the members of the first class of the right name in a file, not of the one on the path (`inherit Nest.A.Y;`): [#270](https://github.com/TheSmuks/pike-language-server/issues/270)
- `inherit Dir;` of a directory module gives the names of its `module.pmod`, which Pike rejects: [#271](https://github.com/TheSmuks/pike-language-server/issues/271)
- Rename does not check whether the new name is already in use: [#301](https://github.com/TheSmuks/pike-language-server/issues/301)
- Go to Definition opens a `private` member through `->`, which Pike does not reach: [#310](https://github.com/TheSmuks/pike-language-server/issues/310)
- Go to Definition on a member of an untyped `object` can use a module file that has the variable's name: [#317](https://github.com/TheSmuks/pike-language-server/issues/317)
- References on a function that Roxen registers under another name (`roxen_perror`, used as `werror`) leave those uses out: [#316](https://github.com/TheSmuks/pike-language-server/issues/316)
- Names in an `#elif` condition have no hover, definition or references: [tree-sitter-pike#29](https://github.com/TheSmuks/tree-sitter-pike/issues/29)
- "Extract to variable" declares `mixed` when it does not know the type, which draws warnings under `#pragma strict_types`: [#308](https://github.com/TheSmuks/pike-language-server/issues/308)
- "Extract to variable" can change a program in which the extracted call replaces the object it is called on, or the variable it is assigned into: [#309](https://github.com/TheSmuks/pike-language-server/issues/309)
