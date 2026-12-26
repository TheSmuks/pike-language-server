#define SHOW() (sprintf("%d", level))
class One { int level = 1; string show() { return SHOW(); } }
class Two { int level = 2; string show() { return SHOW(); } }
int main() { write("%s %s\n", One()->show(), Two()->show()); return 0; }
