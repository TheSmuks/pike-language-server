int other() { return 2; }
int in_block() { import .Kit; return tool(); }
class Shop { import .Kit; int open() { return tool() + 1; } }
int main() { write("%d %d %d\n", in_block(), other(), Shop()->open()); return 0; }
