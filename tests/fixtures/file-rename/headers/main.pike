#include "defs.h"
#include <sub/more.h>
#  include "body.pike" // body.pike as text
string words =
#string "words.h"
;
int main() { write("%d %d %d %s", LIMIT, MORE, shared(), words); return 0; }
