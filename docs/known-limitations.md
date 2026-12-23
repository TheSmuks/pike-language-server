# Known limitations

One line per limitation, each with its issue. A defect belongs in the issue
tracker, not here: fix it, or file it and add the line. Remove the line with the
fix.

- Go to Definition has no answer for symbols implemented in C: [#228](https://github.com/TheSmuks/pike-language-server/issues/228)
- A module that exists in two module directories resolves to the first one only: [#229](https://github.com/TheSmuks/pike-language-server/issues/229)
- Compiler messages that name no symbol are placed on the first token of the line: [#230](https://github.com/TheSmuks/pike-language-server/issues/230)
- A keystroke reparses the whole file (~130 ms at 14,000 lines): [tree-sitter-pike#25](https://github.com/TheSmuks/tree-sitter-pike/issues/25)
- The first outgoing calls or workspace symbol request indexes the whole workspace (about 5 s on Roxen): [#246](https://github.com/TheSmuks/pike-language-server/issues/246)
- After an edit to a header that is included through another header, names from it keep their old position: [#251](https://github.com/TheSmuks/pike-language-server/issues/251)
- References list an included header's declaration in the file that includes it: [#250](https://github.com/TheSmuks/pike-language-server/issues/250)
- A `#define` inside a function body is not found outside that block: [#253](https://github.com/TheSmuks/pike-language-server/issues/253)
- Runtime type inference always answers `mixed`: [#233](https://github.com/TheSmuks/pike-language-server/issues/233)
- `inherit "/master"` resolves to nothing: [#234](https://github.com/TheSmuks/pike-language-server/issues/234)
- Hover and completion answer nothing for members of an untyped receiver: [#235](https://github.com/TheSmuks/pike-language-server/issues/235)
- Hover and Go to Definition answer nothing for a `predef::` operator: [#237](https://github.com/TheSmuks/pike-language-server/issues/237)
- Completion offers nothing after a dot inside `#if constant(…)`: [#238](https://github.com/TheSmuks/pike-language-server/issues/238)
- `format.operatorSpacing` (off by default) can damage `#define` lines: [pike-fmt#30](https://github.com/TheSmuks/pike-fmt/issues/30)
- `pmp install` warns that pike-introspect imports its own namespace: [pike-introspect#11](https://github.com/TheSmuks/pike-introspect/issues/11)
- Members that come through an inherited constant or typedef (`constant Alias = Second; inherit Alias;`) have no answer: issue to be filed by orchestrator
- Completion inside a class that inherits an imported name can offer the members of another import's class, and does not offer inherited members as bare names when the program is a file of the import's directory: issue to be filed by orchestrator
