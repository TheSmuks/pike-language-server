# outside-loop-or-switch

```text
Break outside loop or switch.
```

`break`, `continue`, `case` or `default` stands where there is no loop or `switch` around it.

## Example

```pike
int main() { break; return 0; }
```

## What to do

Move it, or use `return`.

```pike
int main() { while (1) { break; } return 0; }
```
