# argument-after-rest

```text
Can't define more arguments after ...
```

`...` takes all remaining arguments, so nothing can follow it.

## Example

```pike
int sum(int ... numbers, int extra) { return extra; }
```

## What to do

Move the `...` argument to the end.

```pike
int sum(int extra, int ... numbers) { return extra; }
```
