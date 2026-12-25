int total = 1;
int use_before() { int seen = total; int total = 5; return seen * 10 + total; }
int inner(int total) { { int total = 8; total++; } return total; }
function pick(int n) { return lambda(int m) { return n + m + total; }; }
int main() { write("%d %d %d %d\n", use_before(), inner(3), pick(1)(2), total); return 0; }
