# multi-assignment-count

```text
Argument count mismatch for multi-assignment.
```

The number of variables and of values in `[a, b] = ({ ... })` differ.

## Example

```pike
int main() { int a, b; [a, b] = ({ 1 }); return a + b; }
```

## What to do

Add or remove a variable or a value.

```pike
int main() { int a, b; [a, b] = ({ 1, 2 }); return a + b; }
```
