// bun test exits 0 with no summary when any test calls process.exit(0) — every
// file after it is silently skipped. The in-process LSP server's `exit` handler
// does exactly that, so trap it: a stray exit becomes a failing test instead
// of a green suite.
process.exit = ((code?: number) => {
  throw new Error(`process.exit(${code ?? ""}) called inside the test runner`);
}) as typeof process.exit;
