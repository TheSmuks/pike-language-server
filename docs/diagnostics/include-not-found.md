# include-not-found

```text
Couldn't find include file.
```

The file of an `#include` was not found or cannot be read.

## Example

```pike
#include <no_such_file.h>
```

## What to do

Check the path. `"file.h"` is looked up beside the file, `<file.h>` on the include path (`includePaths`).
