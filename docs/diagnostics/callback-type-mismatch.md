# callback-type-mismatch

```text
Type mismatch for callback function _sizeof:
```

Pike calls this function itself, such as `_sizeof` or `_sprintf`, and expects another type.

## Example

```pike
class Box { string _sizeof() { return "one"; } }
```

## What to do

Declare the function with the type in the message.

```pike
class Box { int _sizeof() { return 1; } }
```
