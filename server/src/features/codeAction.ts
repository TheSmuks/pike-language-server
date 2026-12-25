/**
 * Code actions: quick fixes for compiler messages, and source actions.
 *
 * Each quick fix family is a producer (quickFix*.ts) that recognises messages
 * by the words Pike prints and proposes edits. A proposal is offered only after
 * Pike compiled it: the message must be gone and no error may be new.
 */

import type {
  CancellationToken,
  CodeAction,
  CodeActionParams,
  Diagnostic,
  TextEdit,
  WorkspaceEdit,
} from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";

import { parse } from "../parser";
import { COMPILER_CODES, compilerCode } from "./diagnosticCodes";
import { isSuppressible, suppressForLine, suppressInFile } from "./diagnosticSuppressions";
import { organizeImports, withoutOverlaps } from "./codeActionSourceActions";
import { messageText, removeUnusedVariableEdits } from "./codeActionUnusedVariable";
import { kindRequested } from "../util/codeActionKinds.js";
import { extractVariable, type ExtractionContext } from "./extractVariable";
import type { SymbolTable } from "./symbolTable";
import { extraArgumentCandidates, missingArgumentCandidates } from "./quickFixArity";
import { deprecatedKeywordCandidates } from "./quickFixKeywords";
import { addImportCandidates, similarMemberCandidates, similarNameCandidates } from "./quickFixNames";
import type { QuickFixCandidate, QuickFixContext, QuickFixProducer } from "./quickFixTypes";
import { removesDiagnostic, type Compile } from "./quickFixVerify";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** What code actions need besides the request. */
export interface CodeActionContext extends Omit<QuickFixContext, "text" | "tree"> {
  document: TextDocument;
  compile: Compile;
  /** Finds what the names around an expression mean. */
  names: ExtractionContext;
  token?: CancellationToken;
}

/** A proposal that belongs to a diagnostic. */
interface Proposal {
  diagnostic: Diagnostic;
  candidate: QuickFixCandidate;
}

// ---------------------------------------------------------------------------
// Quick fix families
// ---------------------------------------------------------------------------

const unusedVariableCandidates: QuickFixProducer = (diag, ctx) => {
  const edits = removeUnusedVariableEdits(diag, ctx.text);
  return edits.length > 0 ? [{ title: "Remove unused variable", edits }] : [];
};

/** Fixes with one right answer. `source.fixAll` runs on save, so only these. */
const CERTAIN_FIXES: readonly QuickFixProducer[] = [
  unusedVariableCandidates,
  deprecatedKeywordCandidates,
];

const QUICK_FIXES: readonly QuickFixProducer[] = [
  ...CERTAIN_FIXES,
  addImportCandidates,
  similarNameCandidates,
  similarMemberCandidates,
  missingArgumentCandidates,
  extraArgumentCandidates,
];

/** Compiling these calls the function inside them, so a guess would run code. */
const EVALUATED_AT_COMPILE_TIME = /\b(?:_Static_assert|static_assert)\b/;

/** Proposals compiled for one request; diagnostics after that get no fix. */
const PROPOSALS_MAX = 16;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Produce code actions for the given parameters.
 */
export async function produceCodeActions(
  params: CodeActionParams,
  ctx: CodeActionContext,
): Promise<CodeAction[]> {
  const actions: CodeAction[] = [];
  const text = ctx.document.getText();
  const uri = params.textDocument.uri;
  const only = params.context.only;
  const diagnostics = params.context.diagnostics.filter(diag => diag.source === "pike");

  // --- Quick fixes (individual) ---
  if (kindRequested(only, "quickfix")) {
    await collectQuickFixActions(diagnostics, ctx, actions);
    // The compiler's, the lint's and the server's own; not another program's.
    const own = params.context.diagnostics.filter(({ source }) => source?.startsWith("pike"));
    collectSuppressActions(own, ctx.document, actions);
  }

  // --- source.fixAll: apply every fix with one right answer at once ---
  if (kindRequested(only, "source.fixAll")) {
    await collectFixAllActions(diagnostics, ctx, actions);
  }

  // --- source.organizeImports: sort and deduplicate imports ---
  if (kindRequested(only, "source.organizeImports")) {
    collectOrganizeImportsAction(text, uri, actions);
  }

  // --- refactor.extract.variable ---
  if (kindRequested(only, "refactor.extract.variable")) {
    await collectExtractVariableAction(params, ctx, actions);
  }

  return actions;
}

/**
 * What the producers propose. Nothing here waits: the parser caches trees and
 * frees the ones it evicts, so the tree is not used after the first compile.
 */
function propose(
  diagnostics: Diagnostic[], ctx: CodeActionContext, producers: readonly QuickFixProducer[],
): Proposal[] {
  if (diagnostics.length === 0) return [];
  const text = ctx.document.getText();
  if (EVALUATED_AT_COMPILE_TIME.test(text)) producers = CERTAIN_FIXES;
  const fixContext = { ...ctx, text, tree: parse(text, ctx.document.uri) };
  return diagnostics.flatMap(diagnostic => producers.flatMap(produce =>
    produce(diagnostic, fixContext).map(candidate => ({ diagnostic, candidate }))));
}

/** Collect the fixes for each diagnostic that Pike accepts. */
async function collectQuickFixActions(
  diagnostics: Diagnostic[], ctx: CodeActionContext, actions: CodeAction[],
): Promise<void> {
  // Two messages with one answer, such as `static` twice on a line, are one action.
  // Bounded by PROPOSALS_MAX.
  const offered = new Map<string, CodeAction>();
  const proposals = propose(diagnostics, ctx, QUICK_FIXES);
  for (const { diagnostic, candidate } of proposals.slice(0, PROPOSALS_MAX)) {
    if (ctx.token?.isCancellationRequested) return;
    const key = JSON.stringify(candidate);
    const known = offered.get(key);
    if (known) {
      known.diagnostics?.push(diagnostic);
      continue;
    }
    if (!await removesDiagnostic(ctx.compile, ctx.document, candidate.edits, [messageText(diagnostic)])) continue;
    const action: CodeAction = {
      title: candidate.title,
      kind: "quickfix",
      diagnostics: [diagnostic],
      edit: workspaceEdit(candidate, ctx.document),
    };
    offered.set(key, action);
    actions.push(action);
  }
}

/**
 * The codes of a diagnostic and of what it holds from the same line or from another file. Without
 * those of its follow-ups, these would come up once the first is suppressed.
 */
function codesIn({ code, message, range, relatedInformation = [] }: Diagnostic, uri: string): string[] {
  const text = typeof message === "string" ? message : message.value;
  // A client that shows no related information has them as lines of the message.
  const messages = [...text.split("\n").slice(1), ...relatedInformation
    .filter(({ location }) => location.uri !== uri || location.range.start.line === range.start.line).map(related => related.message)];
  const others = messages.map(line => compilerCode(line.split(/\n(?:Expected|Got): /)[0], "warning")).filter(other => COMPILER_CODES[other] !== undefined);
  return [...new Set([String(code), ...others])].filter(isSuppressible);
}

/** After the fixes: every diagnostic can be switched off, on its line or in the file (ADR 0054). */
function collectSuppressActions(diagnostics: Diagnostic[], document: TextDocument, actions: CodeAction[]): void {
  if (diagnostics.length === 0) return;
  const text = document.getText();
  const tree = parse(text, document.uri);
  const offered = new Map<string, CodeAction>();
  for (const diagnostic of diagnostics) {
    if (!isSuppressible(String(diagnostic.code))) continue;
    const codes = codesIn(diagnostic, document.uri);
    const { line } = diagnostic.range.start;
    const edits = {
      [`Suppress ${codes.join(", ")} for this line`]: suppressForLine(text, tree, line, codes),
      [`Suppress ${codes.join(", ")} in this file`]: suppressInFile(text, tree, codes),
    };
    for (const [title, edit] of Object.entries(edits)) {
      if (!edit) continue;
      // Two on one line are one action.
      const key = `${title} ${edit.range.start.line}`;
      const action = offered.get(key) ?? { title, kind: "quickfix", diagnostics: [], edit: { changes: { [document.uri]: [edit] } } };
      action.diagnostics?.push(diagnostic);
      offered.set(key, action);
    }
  }
  actions.push(...offered.values());
}

function workspaceEdit(candidate: QuickFixCandidate, document: TextDocument): WorkspaceEdit {
  const { uri, version } = document;
  if (!candidate.snippet) return { changes: { [uri]: candidate.edits } };
  return { documentChanges: [{ textDocument: { uri, version }, edits: [candidate.snippet] }] };
}

/** Collect a single fix-all action combining the certain fixes. */
async function collectFixAllActions(
  diagnostics: Diagnostic[], ctx: CodeActionContext, actions: CodeAction[],
): Promise<void> {
  const proposals = propose(diagnostics, ctx, CERTAIN_FIXES);
  // A WorkspaceEdit whose ranges overlap is invalid: clients either reject the
  // whole thing or apply both and corrupt the text. Two unused declarators on
  // one line produce edits that share the comma between them, so the fix-all
  // batch has to drop the ones it cannot apply together.
  const edits: TextEdit[] = withoutOverlaps(proposals.flatMap(p => p.candidate.edits));
  if (edits.length === 0) return;
  const messages = proposals.map(p => messageText(p.diagnostic));
  if (!await removesDiagnostic(ctx.compile, ctx.document, edits, messages)) return;
  actions.push({
    title: "Fix all auto-fixable issues",
    kind: "source.fixAll",
    edit: { changes: { [ctx.document.uri]: edits } },
  });
}

/** Collect an organize-imports action if there are edits. */
function collectOrganizeImportsAction(
  text: string,
  uri: string,
  actions: CodeAction[],
): void {
  const edits = organizeImports(text);
  if (edits.length > 0) {
    const changes: Record<string, TextEdit[]> = {};
    changes[uri] = edits;
    actions.push({
      title: "Organize imports",
      kind: "source.organizeImports",
      edit: { changes },
    });
  }
}

/** Collect an extract-variable action if the selection can be extracted. */
async function collectExtractVariableAction(
  params: CodeActionParams, ctx: CodeActionContext, actions: CodeAction[],
): Promise<void> {
  const edits = await extractVariable(params.range, ctx.document, ctx.table, ctx.names);
  if (!edits) return;
  actions.push({
    title: "Extract to variable",
    kind: "refactor.extract.variable",
    edit: { changes: { [ctx.document.uri]: edits } },
  });
}
