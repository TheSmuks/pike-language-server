# missing-accessor

```text
Variable size lacks a setter.
```

A getter is written to and has no setter, or a setter is read and has no getter. Pike 8.0.1956 says so for `::size` only, 8.0.1116 for `size` too.

## Example

```pike
class Box { int `size() { return 1; } } class Crate { inherit Box; void grow() { ::size = 2; } }
```

## What to do

Add the missing `` `name() `` or `` `name=(value) ``.

```pike
class Box { int width = 1; int `size() { return width; } void `size=(int value) { width = value; } } class Crate { inherit Box; void grow() { ::size = 2; } }
```
