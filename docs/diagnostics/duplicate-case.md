# duplicate-case

```text
Duplicate case label.
```

Two `case` labels have the same value, or a `switch` has two `default` labels.

## Example

```pike
int main(int n) { switch (n) { case 1: return 1; case 1: return 2; } return 0; }
```

## What to do

Remove one of them.

```pike
int main(int n) { switch (n) { case 1: return 1; case 2: return 2; } return 0; }
```
