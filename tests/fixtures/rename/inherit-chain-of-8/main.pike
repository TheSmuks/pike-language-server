class C0 { int hook() { return 1; } int run() { return hook() * 10; } }
class C1 { inherit C0; }
class C2 { inherit C1; }
class C3 { inherit C2; }
class C4 { inherit C3; }
class C5 { inherit C4; }
class C6 { inherit C5; }
class C7 { inherit C6; }
class C8 { inherit C7; }
class Leaf { inherit C8; int hook() { return 2; } }
int main() { write("%d %d\n", Leaf()->run(), C0()->run()); return 0; }
