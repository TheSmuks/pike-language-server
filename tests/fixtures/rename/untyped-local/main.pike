program loaded = (program)"lib.pike";
int main() { object direct = loaded(); write("%s\n", direct->greet("c")); return 0; }
