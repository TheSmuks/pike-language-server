# missing-return

```text
Function 'size' declares return type 'int' but contains no return statement
```

The function declares a type and has no `return`. Pike returns 0 and does not warn.

## Example

```pike
int size() { write("size\n"); }
```

## What to do

Return a value, or declare the function `void`.

```pike
void size() { write("size\n"); }
```
