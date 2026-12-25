# misused-extern

```text
Extern declared variable has initializer.
```

`extern` says that an inheriting class defines the symbol, so it cannot have a value or a body here.

## Example

```pike
extern int count = 1;
```

## What to do

Remove `extern`, or the value or body.

```pike
extern int count;
```
