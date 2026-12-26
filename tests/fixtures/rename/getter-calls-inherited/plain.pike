class Temp { int `degrees() { return 1; } }
class Oven { inherit Temp; int `degrees() { return ::`degrees() + 100; } }
int main() { write("%d\n", Oven()->degrees); return 0; }
