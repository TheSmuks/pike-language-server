---
name: pmp-guide
description: Use when installing or updating this repository's Pike dependencies, running a Pike script that needs them, or when a Pike module is not found.
---

# pmp Guide

`pmp` is the Pike package manager. Dependencies are declared in `pike.json` and installed into `modules/`.

| Task | Command |
|------|---------|
| Install the Pike dependencies (once, before the tests) | `pmp install` |
| Run the Pike test suite, as CI does | `bun run test:pike` |
| Run a script that needs an installed module | `pmp run <script> [args]` |

- `bun run test:pike` runs `scripts/test-pike.sh`, which calls `pike` directly with `-M modules -M server/pike -M tests/pike`. It does not use `pmp run`.
- `pmp run` adds only the project's `modules/` and the global module directory to Pike's paths. A script that needs `server/pike` or `tests/pike` needs those `-M` flags itself.
- CI installs `pmp` and the modules in `.github/actions/setup-pike-introspect/action.yml`, which also pins the `pmp` version.
- The server expects `modules/Introspect.pmod`, which pmp 0.6.0 and newer link. Without it, C-module symbols return no answer instead of an error.
