# file-not-parsed

The server cannot read the file, so completion, hover, the outline and the like have no answers for it.

## What to do

The compiler's own messages are still shown.

The message names the cause. A file that takes too long to read mostly has a comment, a string or an `#include <` that nothing ends, and more of them below: close the first one. A file that is nested too deeply has thousands of brackets inside each other, of calls in one chain, or of `#define` lines behind each other: divide it. The limits are far above the largest files of Pike and Roxen.
