class Zero { int val = 1; int seen() { return val; } }
class One {
#include "val.h"
  int own() { return val + twice(); }
}
class Over {
  inherit Zero;
#include "val.h"
}
