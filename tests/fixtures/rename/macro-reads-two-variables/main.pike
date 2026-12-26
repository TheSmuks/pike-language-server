#define ADD(a) (a + bias)
#define TWICE(a) (ADD(a) * 2)
int bias = 100;
int near() { int bias = 5; return ADD(1); }
int nearer(int bias) { return TWICE(1); }
int main() { write("%d %d %d\n", ADD(1), near(), nearer(3)); return 0; }
