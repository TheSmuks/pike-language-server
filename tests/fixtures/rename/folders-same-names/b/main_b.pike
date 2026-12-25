#include <a_tail.h>
#include <b_tail.h>
int main() {
  int mine = Util.own;
  write("%d %d %d %d %d\n", mine, Foo.a_box()->size, Bar.b_box()->size, Foo.a_kind, Bar.b_kind);
  write("%d %d %d %d\n", Foo.a_limit(), Bar.b_limit(), Foo.a_plain(), Bar.b_plain());
  write("%d %d\n", a_tail(), b_tail());
  write("%d %d\n", ((program)"a_child.pike")()->twice(), ((program)"b_child.pike")()->twice());
  write("%d %d\n", ((program)"sub/a_kid.pike")()->a_twice(), ((program)"sub/b_kid.pike")()->b_twice());
  return 0;
}
