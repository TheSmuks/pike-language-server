#!/usr/bin/env bash
set -euo pipefail

# Run a command that downloads something, and run it again when it fails.
#
# Usage: bash scripts/retry.sh <command> [args...]
#
# Five attempts, with 5, 10, 20 and 40 seconds between them. A registry or
# mirror that answers 503 for a moment should not fail a CI job. For tools
# without a retry option of their own; curl has --retry --retry-all-errors.
# scripts/check-fetch-retries.ts fails when a workflow downloads without either.

ATTEMPTS_MAX=5
DELAY_SECONDS="${RETRY_FIRST_DELAY_SECONDS:-5}"

if [ "$#" -eq 0 ]; then
  echo "usage: retry.sh <command> [args...]" >&2
  exit 2
fi

for ((attempt = 1; attempt <= ATTEMPTS_MAX; attempt++)); do
  status=0
  "$@" || status=$?
  if [ "$status" -eq 0 ]; then
    exit 0
  fi
  if [ "$attempt" -lt "$ATTEMPTS_MAX" ]; then
    echo "retry.sh: attempt $attempt of $ATTEMPTS_MAX failed (exit $status), next in ${DELAY_SECONDS}s: $*" >&2
    sleep "$DELAY_SECONDS"
    DELAY_SECONDS=$((DELAY_SECONDS * 2))
  fi
done
echo "retry.sh: gave up after $ATTEMPTS_MAX attempts: $*" >&2
exit "$status"
