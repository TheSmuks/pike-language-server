#include "outer.h"
int go(int bonus) { return DEEP(1) + outer(); }
int main() { write("%d\n", go(3)); return 0; }
