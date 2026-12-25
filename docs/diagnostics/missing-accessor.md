# missing-accessor

```text
Variable size lacks a setter.
```

A getter is written to and has no setter, or a setter is read and has no getter.

## Example

```pike
class Box { int `size() { return 1; } void grow() { size = 2; } }
```

## What to do

Add the missing `` `name() `` or `` `name=(value) ``.

```pike
class Box { int width = 1; int `size() { return width; } void `size=(int value) { width = value; } void grow() { size = 2; } }
```
