# bad-argument-type

```text
Bad argument 1 to double_it.
```

The function does not take a value of this type at this place. The message names both types.

## Example

```pike
int double_it(int x) { return x * 2; }
int main() { return double_it("2"); }
```

## What to do

Pass a value of the expected type. Operators are functions too: `` `+ `` is the one behind `a + b`.

```pike
int double_it(int x) { return x * 2; }
int main() { return double_it(2); }
```
