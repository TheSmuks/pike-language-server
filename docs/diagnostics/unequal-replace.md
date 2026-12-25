# unequal-replace

```text
Optimizer failure in replace().
```

`replace(text, from, to)` with two arrays replaces each string of the first by the one at the same place in the second, so both need the same size. Pike says so in two messages.

## Example

```pike
string swap(string text) { return replace(text, ({ "a", "b" }), ({ "b" })); }
```

## What to do

Give both arrays the same size, pass one string as `to`, or use a mapping.

```pike
string swap(string text) { return replace(text, ({ "a", "b" }), ({ "b", "a" })); }
```
