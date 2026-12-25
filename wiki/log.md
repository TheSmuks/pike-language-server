# Wiki Log

> Chronological record of all wiki actions. Append-only.
> Format: `## [YYYY-MM-DD] action | subject`

## [2026-05-15] create | Wiki initialized

- Domain: Pike Language Server
- Structure created with SCHEMA.md, index.md, log.md
- Raw sources: 15 files from docs/ and docs/decisions/ copied to raw/articles/
- Wiki pages created:
  - entities/: pike, tree-sitter-pike, pike-ai-kb, vscode, other-editors
  - concepts/: tier-3-lsp, two-speed-diagnostics, type-inference, semantic-tokens, signature-help, background-indexing, pike-worker, known-limitations, architecture-audit, ci-architecture, deployment-context
  - comparisons/: lsp-approaches
- All pages have frontmatter, tags from taxonomy, and cross-links

## [2026-12-25] update | Copies that disagreed with docs/

- raw/articles/pike-interface.md: ingested again. The old copy said compiling does not execute code; it can (ADR 0046).
- raw/articles/existing-tooling.md: deleted with its source, which contradicted itself. The survey that replaces it is section B of docs/audits/iteration-10.md.
- raw/articles/other-editors.md: deleted. entities/other-editors.md now points at docs/ instead of repeating the old page.
- entities/pike.md, entities/vscode.md: sources updated.

## [2026-12-25] update | pike-ai-kb is not a part of the server

- entities/pike-ai-kb.md: deleted, with its links from index.md, SCHEMA.md, entities/pike.md and four concept pages. The page said the server delegates queries to pike-ai-kb. It never did: the server runs `pike` through its own worker (Decision 0011), and the owner dropped pike-ai-kb from the project's rules (Decision 0003, AGENTS.md).
- raw/articles/pike-interface.md, lsp-references.md, architecture.md, known-limitations.md: ingested again. The last two were copies of 2026-05-15 that still named pike-ai-kb as a dependency.
