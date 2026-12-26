object plugin = ((program)"plugged.pike")();
int calls(object o, string name) { return !!o[name]; }
int main() { write("%d %d\n", calls(plugin, "resume"), calls(plugin, "wait")); return 0; }
