# dots-mismatch

```text
Range indicator ('..') where elipsis ('...') expected.
```

Pike has `..` for ranges, as in `int(1..9)`, and `...` for any number of arguments. One stands where the other belongs.

## Example

```pike
int sum(int .. numbers) { return sizeof(numbers); }
```

## What to do

Write the one the message asks for.

```pike
int sum(int ... numbers) { return sizeof(numbers); }
```
