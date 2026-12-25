#include "log.h"
void handle(int id) { REPORT("got"); }
void other(int id) { write("%d\n", id); }
int main() { handle(7); other(8); return 0; }
