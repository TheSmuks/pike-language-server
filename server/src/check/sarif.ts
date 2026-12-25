/**
 * A check as SARIF 2.1.0, which code scanning services read.
 *
 * tests/lsp/checkSarif.test.ts holds it against the schema of OASIS.
 */

import { isAbsolute } from "node:path";
import type { Diagnostic, Range } from "vscode-languageserver-types";
import { diagnosticPage } from "../features/diagnosticCodes";
import { pathToUri, uriToPath } from "../util/uri";
import { messageText, severityName, shownPath, type Report, type SeverityName } from "./report";

const LEVELS: Readonly<Record<SeverityName, string>> = { error: "error", warning: "warning", information: "note", hint: "note" };

export function asSarif(report: Report): string {
  const { files, cwd, serverVersion, pikeVersion } = report;
  const codes = [...new Set(files.flatMap(({ diagnostics }) => diagnostics.map(({ code }) => String(code))))].sort();
  const unchecked = files.filter(({ notChecked }) => notChecked !== undefined);
  const run = {
    tool: {
      driver: {
        name: "pike-language-server",
        version: serverVersion,
        informationUri: "https://github.com/TheSmuks/pike-language-server",
        rules: codes.map(ruleOf),
      },
    },
    columnKind: "utf16CodeUnits",
    invocations: [{
      // False also when single files have no answer: a service must not close their old alerts.
      executionSuccessful: report.exitStatus !== 2,
      exitCode: report.exitStatus,
      toolExecutionNotifications: unchecked.map(({ path, notChecked }) => ({
        level: notChecked?.isRoxen ? "warning" : "error",
        message: { text: `Not checked: ${notChecked?.reason}` },
        locations: [{ physicalLocation: { artifactLocation: { uri: artifactUri(path, cwd) } } }],
      })),
    }],
    results: files.flatMap(({ path, diagnostics }) => diagnostics.map((diagnostic) => resultOf(diagnostic, path, cwd, codes))),
    properties: { pikeVersion },
  };
  return `${JSON.stringify({ $schema: "https://json.schemastore.org/sarif-2.1.0.json", version: "2.1.0", runs: [run] }, null, 1)}\n`;
}

function ruleOf(code: string): object {
  const page = diagnosticPage(code);
  return {
    id: code,
    shortDescription: { text: code.replaceAll("-", " ") },
    helpUri: page,
    help: { text: `What it means, an example and how to fix it: ${page}` },
  };
}

function resultOf(diagnostic: Diagnostic, path: string, cwd: string, codes: string[]): object {
  const ruleId = String(diagnostic.code);
  const related = (diagnostic.relatedInformation ?? []).map(({ location, message }, index) => ({
    id: index,
    ...locationOf(uriToPath(location.uri), location.range, cwd),
    message: { text: message },
  }));
  return {
    ruleId,
    ruleIndex: codes.indexOf(ruleId),
    level: LEVELS[severityName(diagnostic)],
    message: { text: messageText(diagnostic) },
    locations: [locationOf(path, diagnostic.range, cwd)],
    ...(related.length > 0 && { relatedLocations: related }),
  };
}

/** LSP counts from 0 and SARIF from 1. In both the end is the place after the last character. */
function locationOf(path: string, { start, end }: Range, cwd: string): object {
  return {
    physicalLocation: {
      artifactLocation: { uri: artifactUri(path, cwd) },
      region: {
        startLine: start.line + 1, startColumn: start.character + 1,
        endLine: end.line + 1, endColumn: end.character + 1,
      },
    },
  };
}

/** Relative where it can be, because a service knows the files by their place in the repository. */
function artifactUri(path: string, cwd: string): string {
  const shown = shownPath(path, cwd);
  if (isAbsolute(shown) || shown.startsWith("../")) return pathToUri(path);
  return shown.split("/").map(encodeURIComponent).join("/");
}
