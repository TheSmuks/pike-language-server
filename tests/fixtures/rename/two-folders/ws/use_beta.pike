// Uses everything the other folder has, and what both have by one name.
#include <beta.h>
import BetaTools;
inherit "beta_base";

class BigBeta {
  inherit Beta.BetaBox;
  int grow_twice(int by) { beta_grow(by); return beta_grow(by); }
}

int main() {
  write("%d %s\n", BETA_LIMIT, beta_header);
  write("%s %s\n", ::beta_name(), beta_title());
  write("%d\n", beta_sum(2, 3));
  write("%s\n", Beta.beta_greeting("you"));
  Beta.BetaBox box = Beta.BetaBox();
  write("%d %d\n", box->beta_grow(2), box->beta_size);
  write("%d\n", BigBeta()->grow_twice(4));
  write("%s\n", Net.Server.beta_serve());
  write("%d\n", Common.common_version());
  return 0;
}
