# case-not-constant

```text
Case label isn't constant.
```

The value after `case` is not known at compile time.

## Example

```pike
int main(int n) { int one = 1; switch (n) { case one: return 1; } return 0; }
```

## What to do

Use a `constant`, or an `if`.

```pike
constant one = 1;
int main(int n) { switch (n) { case one: return 1; } return 0; }
```
