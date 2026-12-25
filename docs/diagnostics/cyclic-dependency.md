# cyclic-dependency

```text
Cannot inherit program in pass 1 which is only a placeholder.
```

Two classes need each other before either is complete, or a class inherits itself.

## Example

```pike
class Node { inherit Node; }
```

## What to do

Move what both need into a third class.

```pike
class Node { Node next; }
```
