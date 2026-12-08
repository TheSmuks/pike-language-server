// Corpus: basic-nonstrict.pike
// Exercises: Compilation without #pragma strict_types
// Priority: P0
// Expected: Compiles cleanly without strict mode.
// Same code would produce type errors under strict_types.
// This file tests that the harness captures non-strict diagnostics correctly.

// No #pragma strict_types — this file compiles in Pike's default lenient mode

int main() {
  // Narrowing a union is silently accepted without strict_types; with it,
  // Pike warns "An expression of type int | string cannot be assigned ...".
  int|string v = 1;
  int x = v;
  string|float sf = "s";

  // A mixed argument to a typed parameter — accepted without strict_types.
  mixed result = add(sf == "s" ? 1 : 2, x);

  return 0;
}

// Typed function — the type annotations here define its contract,
// but without strict_types at the call site, violations are not caught.
int add(int a, int b) {
  return a + b;
}
