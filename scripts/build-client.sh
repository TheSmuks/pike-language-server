#!/usr/bin/env bash
# Build the VSCode extension client bundle.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$SCRIPT_DIR")"

esbuild "$ROOT/client/extension.ts" \
  --bundle \
  --outfile="$ROOT/client/dist/extension.cjs" \
  --out-extension:.js=.cjs \
  --platform=node \
  --target=node22 \
  --format=cjs \
  --sourcemap \
  --external:vscode

