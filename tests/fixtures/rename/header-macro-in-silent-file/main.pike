#include "bias.h"
int main() {
  int bias = 5;
  write("%d %d %d\n", ADD(1), bias, ((program)"kid.pike")()->add_one());
  return 0;
}
