class A { extern int total; int twice() { return total * 2; } }
class B { int total = 5; }
class C { inherit B; inherit A; }
class D { inherit A; inherit B; }
class P { int size(); int half() { return size() / 2; } }
class Q { int size() { return 8; } }
class R { inherit Q; inherit P; }
int main() {
  write("%d %d %d\n", C()->twice(), D()->twice(), R()->half());
  return 0;
}
