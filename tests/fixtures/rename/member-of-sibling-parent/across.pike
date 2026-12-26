inherit "store.pike";
inherit "report.pike";
class Alone { int count = 30; int f() { return count; } }
int main() { write("%d %d\n", report(), Alone()->f()); return 0; }
