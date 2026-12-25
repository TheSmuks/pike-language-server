# index-not-in-module

```text
Index 'flaten' not present in module Array.
```

The module exists, but it has no member with this name.

## Example

```pike
array a = Array.flaten(({ 1, ({ 2 }) }));
```

## What to do

Correct the spelling. Editors that show quick fixes offer the nearest member names.

```pike
array a = Array.flatten(({ 1, ({ 2 }) }));
```
