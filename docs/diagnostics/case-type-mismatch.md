# case-type-mismatch

```text
Type mismatch in case.
```

The value of a `case` can never be equal to the value of the `switch`, because their types differ. A range such as `case 1..5:` in a switch on a constant is reported too.

## Example

```pike
int main(int count) { switch (count) { case "one": return 1; } return 0; }
```

## What to do

Compare values of one type.

```pike
int main(int count) { switch (count) { case 1: return 1; } return 0; }
```
