class A { int total = 1; int get_a() { return total; } }
class B { int total = 5; int get_b() { return total; } }
class C { inherit A; inherit B; int own() { return total; } }
int main() { C c = C(); write("%d %d %d %d\n", c->get_a(), c->get_b(), c->own(), c->total); return 0; }
