inherit "base.pike";
inherit "lib/deep" : deep;
class Near { inherit "./base"; int legs() { return ::legs() + 1; } }
int main() {
  program by_cast = (program)"lib/deep.pike";
  write("%d %d %d\n", legs(), Near()->legs(), by_cast()->twice() + ((program) "base")()->legs());
  return 0;
}
