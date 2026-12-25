// Uses everything the other folder has, and what both have by one name.
#include <alpha.h>
import AlphaTools;
inherit "alpha_base";

class BigAlpha {
  inherit Alpha.AlphaBox;
  int grow_twice(int by) { alpha_grow(by); return alpha_grow(by); }
}

int main() {
  write("%d %s\n", ALPHA_LIMIT, alpha_header);
  write("%s %s\n", ::alpha_name(), alpha_title());
  write("%d\n", alpha_sum(2, 3));
  write("%s\n", Alpha.alpha_greeting("you"));
  Alpha.AlphaBox box = Alpha.AlphaBox();
  write("%d %d\n", box->alpha_grow(2), box->alpha_size);
  write("%d\n", BigAlpha()->grow_twice(4));
  write("%s\n", Net.Client.alpha_dial());
  write("%d\n", Common.common_version());
  return 0;
}
