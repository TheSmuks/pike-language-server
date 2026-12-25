class Inner { int v = 6; int get() { return v; } }
int free() { return Inner()->get(); }
