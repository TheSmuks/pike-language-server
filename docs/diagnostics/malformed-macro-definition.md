# malformed-macro-definition

```text
Expecting comma in macro definition.
```

The arguments of a `#define` are not a list of names separated by commas.

## Example

```pike
#define ADD(a b) ((a) + (b))
```

## What to do

Correct the list.

```pike
#define ADD(a, b) ((a) + (b))
```
