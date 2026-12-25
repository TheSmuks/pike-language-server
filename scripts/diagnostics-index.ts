#!/usr/bin/env bun
/**
 * Writes docs/diagnostics/README.md, the list of all diagnostic codes, from the
 * pages beside it. tests/tooling/diagnosticCodes.test.ts fails when it is old.
 *
 *   bun run scripts/diagnostics-index.ts
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const PAGES_DIR = resolve(import.meta.dir, "..", "docs", "diagnostics");
const INDEX = "README.md";

export interface Page {
  code: string;
  /** What Pike or the server prints for `example`. */
  message?: string;
  /** The message in the words of each version of Pike, that one first. */
  wordings: string[];
  meaning: string;
  example?: string;
  /** Other files the example needs, by name. */
  files: Record<string, string>;
  /** The example without the mistake. */
  corrected?: string;
}

export function readPages(): Page[] {
  return readdirSync(PAGES_DIR).filter(file => file.endsWith(".md") && file !== INDEX)
    .map(file => file.slice(0, -".md".length)).sort()
    .map(code => parsePage(code, readFileSync(join(PAGES_DIR, `${code}.md`), "utf8")));
}

function parsePage(code: string, text: string): Page {
  if (!text.startsWith(`# ${code}\n`)) throw new Error(`${code}.md must begin with "# ${code}"`);
  const block = (section: string, language: string): string | undefined =>
    new RegExp(`\`\`\`${language}\n(.*?)\n\`\`\``, "s").exec(section)?.[1];
  const [head, advice] = text.split("\n## What to do\n");
  if (advice === undefined) throw new Error(`${code}.md has no "## What to do"`);
  const intro = head.split("\n## Example\n")[0];
  return {
    code,
    message: block(intro, "text"),
    wordings: [...intro.matchAll(/```text\n(.*?)\n```/gs)].map(([, wording]) => wording),
    meaning: intro.replace(/^# .*\n/, "").replace(/```text\n.*?\n```/gs, "").trim(),
    example: block(head, "pike"),
    files: Object.fromEntries([...head.matchAll(/```pike (\S+)\n(.*?)\n```/gs)].map(([, name, text]) => [name, `${text}\n`])),
    corrected: block(advice, "pike"),
  };
}

export function indexText(pages: Page[]): string {
  const cell = (text: string): string => text.replaceAll("|", "\\|").replaceAll("\n", " ");
  const rows = pages.map(({ code, message, meaning }) =>
    `| [${code}](./${code}.md) | ${message ? `\`\` ${cell(message)} \`\`` : ""} | ${cell(meaning.split(/(?<=\.) (?=[A-Z])/)[0])} |`);
  return `# Diagnostic codes

<!-- Written by scripts/diagnostics-index.ts from the pages. Do not edit. -->

Every diagnostic of the Pike language server has a code. It names the kind of
problem and stays the same wherever the problem occurs. Editors show it beside
the message, and link it to its page.

To switch one off or change its severity, use the setting
\`pike.languageServer.diagnosticSeverity\` (initialization option
\`diagnosticSeverity\`), for example \`{ "unused-parameter": "off" }\`. To
suppress it in one place, write a comment on a line of its own, or choose one of
the two "Suppress" quick fixes, which write it:

\`\`\`pike
// pike-lsp: ignore-next-line unused-local
// pike-lsp: ignore-file unused-parameter, missing-return
\`\`\`

| Code | Message, for example | Meaning |
|---|---|---|
${rows.join("\n")}
`;
}

export const readIndex = (): string => readFileSync(join(PAGES_DIR, INDEX), "utf8");

if (import.meta.main) writeFileSync(join(PAGES_DIR, INDEX), indexText(readPages()));
