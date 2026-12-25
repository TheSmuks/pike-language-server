inherit "frame.pike";
class Part { string label() { return "mine"; } int n = 2; }
int main() { write("%d %s %d\n", make(), name(), Part()->n); return 0; }
