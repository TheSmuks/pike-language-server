# variant-overridden

```text
Overriding variant function size() with non-variant in the same class.
```

A function marked `variant` and one that is not have the same name.

## Example

```pike
class Box {
  variant int size(int a) { return 1; }
  int size(string a) { return 2; }
}
```

## What to do

Mark both `variant`.

```pike
class Box {
  variant int size(int a) { return 1; }
  variant int size(string a) { return 2; }
}
```
