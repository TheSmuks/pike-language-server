// Test file for unreachable code lint detection
//
// Expected lint diagnostics:
// - unreachable-code: 'write("never")' is unreachable (after return)
// - unreachable-code: 'x = 99' is unreachable (after break)
// - unreachable-code: 'write("after continue")' is unreachable (after continue)
// - NO warning for code after if-return (the if may not execute)

int test_return() {
  return 42;
  write("never"); // unreachable
}

int test_break() {
  for (int i = 0; i < 10; i++) {
    if (i == 5) {
      break;
      int x = 99; // unreachable
    }
  }
  return 0;
}

void test_continue() {
  for (int i = 0; i < 10; i++) {
    if (i == 3) {
      continue;
      write("after continue"); // unreachable
    }
    write("ok");
  }
}

// Guard clause — NOT unreachable (the return is conditional)
string test_guard(int x) {
  if (x < 0) {
    return "negative";
  }
  return "non-negative";
}
