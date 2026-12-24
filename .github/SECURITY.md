# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability, please report it responsibly:

- **Do not** open a public issue.
- Contact [@TheSmuks](https://github.com/TheSmuks) directly or use GitHub's private vulnerability reporting feature.
- Include enough detail to reproduce and assess the issue.

We will acknowledge receipt within 48 hours and aim to provide a fix or mitigation within a reasonable timeframe.

## Compiling runs workspace code

Compiler-backed features (diagnostics, compiler-inferred types, AutoDoc) compile the files you open, and compiling Pike runs code from the workspace. This is how Pike works and is expected in a trusted workspace. For code you do not trust, start the server with the initialization option `trust: "syntaxOnly"`; it then never starts Pike. The VS Code extension does this in Restricted Mode.

A way to make the server start Pike, or run workspace code by other means, with `trust: "syntaxOnly"` or in Restricted Mode **is a vulnerability**: please report it.

## Scope

This policy applies to the Pike Language Server LSP implementation:

- The LSP server implementation (`server/`), including the Pike code it runs (`server/pike/`)
- The VSCode extension (`client/`)
- The development tools and corpus files (`tools/`, `corpus/`)

Third-party dependencies should be reported to their respective maintainers.

## Supported Versions

Security updates apply to the current stable release line. When a new major version is released, only the latest minor version of the previous major receives security patches.
