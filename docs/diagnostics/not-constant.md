# not-constant

```text
Constant definition is not constant.
```

The value of a `constant` or an `enum` depends on something known only when the program runs.

## Example

```pike
int start = 1;
constant size = start;
```

## What to do

Use a value known at compile time, or a variable.

```pike
constant size = 1;
int start = size;
```
