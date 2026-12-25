# unused-private

```text
leftover is private but not used anywhere.
```

Nothing outside the class can use a `private` symbol, and nothing inside does.

## Example

```pike
class Counter { private int leftover; }
```

## What to do

Remove it, or drop `private` when other code should use it.

```pike
class Counter { private int count; int next() { return ++count; } }
```
