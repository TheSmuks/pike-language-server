# too-many-arguments

```text
Too many arguments to double_it (expected 1 arguments).
```

The function takes fewer arguments than the call has. For `sprintf` and its relatives, the format string decides how many.

## Example

```pike
int double_it(int x) { return x * 2; }
int main() { return double_it(1, 2); }
```

## What to do

Remove the extra arguments.

```pike
int double_it(int x) { return x * 2; }
int main() { return double_it(1); }
```
