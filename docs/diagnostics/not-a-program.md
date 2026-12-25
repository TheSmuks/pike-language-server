# not-a-program

```text
Illegal program pointer.
```

A class is expected here, for `inherit` or as a type, and the expression is something else.

## Example

```pike
inherit Stdio.write_file;
```

## What to do

Name a class or a program.

```pike
inherit Stdio.File;
```
