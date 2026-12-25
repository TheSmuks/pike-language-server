# not-in-local-scope

```text
step not defined in local scope.
```

`local::name` looks only in the class itself, and the class does not have the name.

## Example

```pike
class Counter { int next() { return local::step(); } }
```

## What to do

Declare the name in the class, or drop `local::`.

```pike
class Counter {
  int step() { return 1; }
  int next() { return local::step(); }
}
```
