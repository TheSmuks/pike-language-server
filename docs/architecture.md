# Architecture

> This document describes the system design and component structure. Keep it updated as the project evolves.

## Overview

Pike Language Server is a tier-3 LSP implementation for the Pike programming language. It uses tree-sitter-pike as its syntactic parser and invokes the Pike compiler (`pike`) as an oracle for semantic information — diagnostics, types, and symbol resolution.

## System Diagram

```mermaid
graph TD
    VSCode[VSCode Extension] -->|LSP Protocol| Server[LSP Server]
    Server -->|Parse| TS[tree-sitter-pike]
    Server -->|Fast Lint| LintLayer[Lint Layer]
    LintLayer -->|structural checks| TS
    Server -->|Diagnostics/Types/Symbols| Oracle[Pike Oracle]
    Oracle -->|direct invocation| Pike[pike binary]
    Server -->|Completion| Completion[Completion Engine]
    Completion -->|type inference| TypeResolver[Type Resolver]
    Completion -->|stdlib index| AutoImport[Auto-Import]
    Server -->|Code Actions| CodeAction[Code Actions]
    CodeAction -->|quick fixes| QuickFix[Quick Fixes]
    QuickFix -->|compile before offering| Oracle
    CodeAction -->|template| Autodoc[AU1 Autodoc //!!]
    CodeAction -->|accessors| GetterSetter[GS1 Getters/Setters]
    Server -->|Inlay Hints| InlayHints[Inlay Hints]
    InlayHints -->|type hints| TypeResolver
    InlayHints -->|param labels| TypeResolver
    Server -->|Signature Help| SigHelp[Signature Help]
    SigHelp -->|constructor| TypeResolver
    SigHelp -->|method resolution| TypeResolver
    Server -->|Test| Harness[Test Harness]
    Harness -->|Ground Truth| Pike
    Harness -->|Compare| Server
```

## Project Structure

```
server/           # LSP server (TypeScript, vscode-languageserver-node)
client/          # VSCode extension that hosts the LSP server
server/pike/      # Pike runtime shipped with the server — worker.pike + Common.pike
tools/pike-oracle/ # Dev-only: invokes pike, captures ground truth, compares LSP output
tools/roxen-lab/  # Dev-only: Docker Roxen 6.1 environment and parse oracle
corpus/           # Pike files covering language features the LSP must handle
  files/          # Actual Pike source files
  manifest.md     # Inventory of files and what features each exercises
docs/             # Investigation results, interface documentation
  decisions/      # Architecture Decision Records
decisions/        # Root-level decision documents (template convention)
```

## Core Components

### LSP Server (`server/`)

TypeScript application using `vscode-languageserver-node`. Handles LSP protocol, manages document state, coordinates between tree-sitter parsing and pike oracle queries.

### VSCode Extension (`client/`)

Hosts the LSP server as a subprocess. Registers Pike as a language for `.pike`, `.pmod`, `.mmod` files. Provides configuration UI, and the commands: what the server knows is asked of it (`serverCommands.ts`), and Pike is started without a shell (`runPike.ts`) ([0063](decisions/0063-commands-ask-the-server-and-start-pike-without-a-shell.md)).

### Pike oracle tooling (`tools/pike-oracle/`)

Dev-only. Invokes `pike` on corpus files, captures output, produces structured ground-truth snapshots, and compares LSP output against them. Canary tests guard the tooling itself. Never shipped — the Pike code the server actually spawns at runtime lives in `server/pike/`.

### Corpus (`corpus/`)

Pike source files exercising the language features the LSP must handle: cross-module imports, inheritance, generic types, version compatibility, the full type system.

## Feature Modules

### Fast Lint Layer (`server/src/features/lintRules/`)

Tree-sitter-based lint rules running on every keystroke (<5ms). Detects structural issues: unused variables and parameters (`unused-local`, `unused-private`, `unused-parameter`), unreachable code (`unreachable-code`), missing return statements (`missing-return`), and uses of deprecated names (`deprecated`). Every diagnostic of the server and the compiler has such a code, from the table in `diagnosticCodes.ts`, and links to its page in `docs/diagnostics/` ([0052](decisions/0052-diagnostic-codes-name-the-rule.md)). An unused symbol is a Warning only where `pike -w` warns about it; every other one, and every unused parameter, is a Hint that fades the name ([0043](decisions/0043-lint-severity-follows-the-compiler.md)). A lint finding is left out where the Pike compiler reports the same thing, and on lines with a compiler error — Pike is always authoritative.

### What Pike implements in C (`cSymbol*.ts`)

The last tier of Go to Definition. A symbol without a Pike source gets a Markdown page in the cache directory, with the text of hover and a link to its line in Pike's repository ([0064](decisions/0064-a-page-for-what-is-implemented-in-c.md)).

- `cSymbols.ts` — finds a path in the index `c-symbols.json`
- `cSymbolPath.ts` — which of them a name in a Pike file means
- `hoverBuiltin.ts` — the text about it, for hover and for the page
- `cSymbolDefinition.ts` — the location
- `cSymbolPage.ts` — the text of the page, and the file
- `scripts/build-c-symbols-index.ts` builds the index from clones of Pike's repository

### Completion Engine (`completion*.ts`)

Multi-stage completion: (1) keyword, (2) scoped local symbols from symbol table, (3) members after `->` and `.`, whose receiver is typed by the engine Go to Definition uses ([ADR 0047](decisions/0047-completion-uses-the-definition-type-engine.md)), (4) auto-import suggestions from stdlib reverse index. Commit characters (`.` and `(`) for immediate acceptance.

- `completionTrigger.ts` — main trigger and dispatcher
- `completion.ts` — orchestrator and public API
- `completion-items.ts` — item construction and filtering
- `completion-stdlib.ts` — stdlib index loading and search
- `completionReceiver.ts` — reads the receiver before `->` or `.` backwards from the caret
- `completion-members.ts` — types that receiver and lists its members
- `completion-keys.ts` — the keys of a mapping that the function already uses, after `->` and in `["` (ADR 0067)
- `completion-resolution.ts` — the index and the files as completion reads them, with the typed copy in place of the open file
- `completion-compiler.ts` — asks the compiler for the members of a receiver the source does not type ([ADR 0051](decisions/0051-type-at-a-position-by-compiling.md))
- `programMembers.ts` — every member of a class or file, by the rules Go to Definition finds one by
- `completion-callArgs.ts` — argument-list completion
- `completion-scopeAccess.ts` — `::` scope access completion
- `completion-snippets.ts` — snippet generation helpers
- `completion-scope.ts` — scope symbol resolution

### Signature Help (`signatureHelp*.ts`)

Type-aware: resolves `Dog("Rex",` to constructor `create()` params, and `d->bark("hi",` to method signature via type -> class -> method lookup. Active parameter tracking highlights which parameter the cursor is on.

- `signatureHelp.ts` — main handler
- `signatureHelp-resolve.ts` — parameter resolution logic

### Inlay Hints (`inlayHints.ts`)

Parameter name labels at call sites, with `comma_expr` unwrapping and method resolution. There are no type hints: every Pike declaration carries a type.

### Code Actions (`codeAction*.ts`, `quickFix*.ts`, `extractVariable*.ts`, `autodocTemplate.ts`, `getterSetter.ts`)

- **Quick fixes** for compiler messages. Every one is compiled before it is offered: the message must be gone and no error new ([ADR 0048](decisions/0048-quick-fixes-are-compiled-first.md)).
  - Names (`quickFixNames.ts`): add the import that brings an undefined name in, or spell it like the nearest name in scope or in the module.
  - Arity (`quickFixArity.ts`): for `Too few arguments to f (got 1).`, insert a value of each missing type as a snippet, if the client supports snippet edits. For `Too many arguments to f (expected 2 arguments).`, remove the extra ones, if they are all literals or plain names.
  - Keywords (`quickFixKeywords.ts`): `static` to `protected`, `nomask` to `final`.
  - Unused variables (`codeActionUnusedVariable.ts`): remove the declaration.
- **Extract to variable** (`extractVariable.ts`). Works on the tree alone, so it also works without Pike, and declines when in doubt: the program must compile and do the same as before.
  - `extractVariablePlace.ts`: the statement to declare in front of. Lists the shapes that evaluate the expression exactly once; every other shape declines. A body without braces gets them.
  - `extractVariableOrder.ts`: Pike evaluates from left to right, so a call must not move ahead of something it could change, or the reverse.
  - `extractVariableType.ts`: the type, from `ExpressionTyper` with `declaredOnly`, which leaves out the guesses that are good enough for navigation. Otherwise `mixed`.
- **Autodoc template** (AU1): `//!!` trigger above a declaration generates a `//!` skeleton with `@param` and `@returns` sections.
- **Getters/setters** (GS1): Generates `get_x()` / `set_x(value)` methods for class member variables.

### Type Resolver (`typeResolver.ts`)

Centralized type inference: resolves member access (`obj.field`), arrow access (`obj->method`), chained calls, and constructor types. Uses symbol table scope lookup with range-overlap for class scope discovery.

### PikeWorker (`pikeWorker*.ts`, 3 modules)

Manages the Pike compiler subprocess with a priority queue (one request at a time), idle eviction, and SIGKILL escalation. Supports `warmUp()` for pre-warming during initialization. All responses validated at runtime via `jsonValidation.ts`.

- `pikeWorker.ts` — public API
- `pikeWorkerProcess.ts` — subprocess lifecycle and communication
- `pikeWorkerTypes.ts` — shared types

With the initialization option `trust: "syntaxOnly"` no Pike process is ever started. `pikeTrust.ts` holds the gate; `pikeWorkerSpawn.ts` and `pikeDetection.ts` ask it and are the only files that start a process ([0046](decisions/0046-trust-gate-for-the-compiler.md)).

### Navigation (`navigation*.ts`, 7 modules)

Go-to-definition, references, implementation, document highlights, call hierarchy, folding ranges, selection ranges, and document symbols. Cross-file resolution via inherit/import chains.

- `navigationHandler.ts` — dispatcher
- `navigationGoTo.ts` — definition/implementation
- `navigationRefactoring.ts` — rename/prepare rename/workspace symbol
- `navigationCompletion.ts` — references/highlights
- `navigationDocumentFeatures.ts` — document symbol/folding/selection
- `navigationAdvanced.ts` — call hierarchy
- `navigationInclude.ts` — include/import navigation

Definition follows Pike's own binding order (ADR 0044, ADR 0045). A name never resolves because something elsewhere is spelled the same: when its owner is unknown, the answer is nothing.

- `crossFileDefinition.ts` — a name this file does not declare: headers, inherits, imports, globals, modules
- `accessTarget.ts` — the member in `expr->name` and `Module.name`
- `expressionType.ts` — what an expression can be, read from the source; `macroArguments.ts` reads what a macro's parameter is from its calls
- `flowValues.ts` — what a local variable holds where it is read (ADR 0067): `variableFlow.ts` finds the last assignment and the checks that hold there, `variableWrites.ts` and `macroWrites.ts` what assigns it, `typeChecks.ts` reads the conditions. Definition, hover and completion ask for it; rename, references and call hierarchy never do
- `mappingKeys.ts` — the string keys a function uses on one mapping, for completion and hover. A key is no declaration: definition and references know none
- `nameBinding.ts` — one name in one place: each scope from the inside out (its own names and its headers', inherits, imports) → globals → module path
- `occurrences.ts` — every use of a name, for references, rename, code lens and call hierarchy (ADR 0049); `overrideFamily.ts` finds the members that replace one another, `receiverText.ts` reads the receiver of an access without parsing the file
- `fileRename.ts` — the edits for the lines that name a file, before the editor renames it, and a message for what is in doubt or cannot be done (ADR 0066). `fileMentions.ts` finds what names the file, in code through `occurrences.ts` and in strings through `pathsInText.ts` and in names that a macro puts together through `macroPastes.ts`; `newFileNameRefusal.ts` says whether the new name is free
- `stringLiterals.ts` — the strings of a text with the value Pike gives them, and where each character of it is written
- `builtinNames.ts` — the names that Pike gives every program, which a module of that name does not hide
- `programPaths.ts` — the inherits and imports of a file in textual order, with its headers expanded; every search goes through this list
- `inheritPathBinding.ts` — the program an `inherit` path names: its first name bound through that list, the rest as members
- `workspaceResolution.ts` — the search itself, and the members that come through an inherit
- `globalNames.ts`, `roxenLoaderGlobals.ts` — `add_constant()` names of Pike's master and of Roxen's loader
- `liveSymbolTable.ts` — the only way these read another file's table: an outline when the index has none, so the first click needs no scan
- `fileOutline.ts`, `outlineText.ts` — the declarations of a file the index does not hold, read without function bodies. An outline never enters the index: references and call hierarchy need the bodies
- `tableLookup.ts` — a table's declarations by name and by line, and its references by line, indexed once per table. Resolvers look names up here and do not scan the arrays

### Symbol Table Pipeline

Headers come first: `includePreparation.ts` indexes what a file `#include`s before the file's own table is built, because `includeWiring.ts` copies their names into it and skips a header without a table.

High-performance symbol table construction with O(R log S) scope lookup.

- `symbolTable.ts` — symbol table builder: declarations, scopes, references
- `declarationCollector.ts` — tree-sitter node → declaration extraction
- `declarationBlockCollectors.ts` — block-scoped declaration collectors
- `referenceCollector.ts` — identifier reference collection
- `scope-helpers.ts` — scope construction helpers
- `cacheHash.ts` — DJB2 content hash utility (shared between index and cache)

### Workspace Indexing (`workspaceIndex.ts`, `backgroundIndex.ts`, `persistentCache.ts`)

Two-phase startup: cache restore (synchronous) → stale refresh (background) → full background index. Per-file cache entries with forward-dependency serialization enable pruned invalidation on restart.

- `workspaceIndex.ts` — central index: file entries, symbol tables, dependency graph
- `backgroundIndex.ts` — batch file discovery, parallel parse, sequential upsert
- `persistentCache.ts` — per-file JSON cache with atomic writes and format versioning
- `profiler.ts` — optional per-phase timing for build pipeline profiling

## Two-Speed Diagnostics

The LSP uses a two-speed diagnostic architecture:

| Speed | Source | Latency | Trigger | Scope |
|-------|--------|---------|---------|-------|
| Fast | tree-sitter lint | <5ms | Every keystroke | Structural issues |
| Slow | Pike compiler | ~500ms | Debounced | Semantic issues |

A lint finding is left out where Pike reports the same thing in the same place, and on lines with a compiler error, preventing duplicate or conflicting messages. Pike reports a line only; `diagnosticRanges.ts` finds the place on it, with a rule per code in `diagnosticPlaces.ts`. `diagnosticFolding.ts` finds the messages that provably follow from another one, `diagnosticFindings.ts` joins them ([0053](decisions/0053-one-mistake-is-one-diagnostic.md)).

`deprecation.ts` decides what is deprecated and marks the declarations of a symbol table; the outline, workspace symbols, completion and semantic tokens read that mark. The lint rule finds the uses a table resolves itself, `deprecatedElsewhere.ts` those of names from other files, and `mergeDiagnostics` turns each into a warning where Pike warns about the line.

Last, `diagnosticSuppressions.ts` leaves out what `// pike-lsp:` comments switch off and `diagnosticRules.ts` applies the severities of the user, before the cap ([0054](decisions/0054-settings-and-comments-switch-codes-off.md)).

"Check workspace" is `workspaceCheck/`: it starts this program a second time (`jobProcess.ts`), where `check/workspaceJob.ts` runs the engine of `check`, and keeps what comes back for the files that are not open (`problemList.ts`) until any Pike file changes. Then all of these files are checked again.

`diagnosticDelivery.ts` is the one way out. It pushes the list of a file, or keeps it for the client that pulls that file and asks for a refresh when it changes, so that no problem is shown twice or lost ([0065](decisions/0065-pull-for-open-files-push-for-the-rest.md)).

## External Integrations

| Dependency | Purpose | Version |
|------------|---------|---------|
| [tree-sitter-pike](https://github.com/TheSmuks/tree-sitter-pike) | Syntactic parser (WASM) | v1.5.1 |
| [pike-introspect](https://github.com/TheSmuks/pike-introspect) | Runtime symbol lookup in the Pike worker | v0.2.0 |
| [pike-fmt](https://github.com/TheSmuks/pike-fmt) | Formatter, imported in-process | 0.1.10 |
| `pike` binary | Ground truth for diagnostics, types, symbols | 8.0+ |
| `vscode-languageserver-node` | LSP protocol implementation | latest |
| `stdlib-autodoc.json` | Stdlib API index for auto-import/signature help | beside the bundle, read once by `server/src/bundledData.ts` (ADR 0059) |
| `c-symbols.json`, `c-symbols-autodoc.json` | What Pike implements in C, its place in the sources of 8.0.1116 and 8.0.1956, and its documentation | beside the bundle, read when a page is made and not kept (ADR 0064) |

## Development Environment

- Node.js 22+
- bun package manager
- Pike 8.0+ on PATH
- VS Code 1.91+ for extension development
