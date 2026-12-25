# unused-parameter

```text
Parameter 'value' is unused
```

The function never uses this argument. Pike does not warn about it, so the name is only faded.

## Example

```pike
int size(int value) { return 1; }
```

## What to do

Nothing, when a caller passes it anyway. Begin the name with `_` to say that it is unused on purpose.

```pike
int size(int _value) { return 1; }
```
