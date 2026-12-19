// Unused declarations of every form. tests/lsp/lint.test.ts compares the linter's
// Warnings on this file with what `pike -w` reports; constants and functions are
// left out because the linter checks only variables.
int f(array a, string s) {
  int plain;
  int init = 1;
  int m1, m2 = 2, m3;
  int assigned; assigned = 1;
  int incremented; incremented++;
  mixed err = catch { f(a, s); };
  foreach (a; int idx; mixed val) f(a, s);
  foreach (a, mixed el) f(a, s);
  sscanf(s, "%d%s", int c, string rest);
  if (int cond = f(a, s)) f(a, s);
  if (string cond_bare) f(a, s);
  for (int i = 0; 0;) f(a, s);
  [int d1, int d2] = a;
  int captured; function g = lambda() { return captured; };
  { int blk; }
  function(int:int) h = lambda(int lp) { int inlam; return 1; };
  class Inner { int pub; private int priv; private int privInit = 2; };
  return 0;
}
private int fp; private int fpi = 1; protected int prot; private string q1, q2;
int main() { for (int loop; 0;) 1; while (int w) 1; return 0; }
