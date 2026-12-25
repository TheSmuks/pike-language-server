class Part { int n = 1; string label() { return "part"; } }
int make() { return Part()->n; }
string name() { return Part()->label(); }
