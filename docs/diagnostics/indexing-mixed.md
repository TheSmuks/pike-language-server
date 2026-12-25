# indexing-mixed

```text
Indexing mixed.
```

Under `#pragma strict_types`: nothing is known about the value that is indexed.

## Example

```pike
#pragma strict_types
mixed first(mixed values) { return values[0]; }
```

## What to do

Declare a narrower type for it.

```pike
#pragma strict_types
mixed first(array values) { return values[0]; }
```
