#define HEADER "macro.h"
#include HEADER
constant plugins = ({ "listed.pike" });
int main() {
  write("%d\n", compile_file(__DIR__ + "/plugin.pike")()->run());
  write("%d\n", ((program)plugins[0])()->run());
  write("%d\n", master()->resolv("Named")->run());
  write("%d\n", ((program)("joined" ".pike"))()->run());
  write("%d\n", compile_string("inherit \"coded.pike\";", __FILE__)()->run());
  write("%d\n", FROM_MACRO);
  return 0;
}
