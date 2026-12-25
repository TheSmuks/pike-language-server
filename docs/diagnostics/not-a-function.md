# not-a-function

```text
Attempt to call a non function value local variable.
```

The value before `(` is not a function, a class or anything else that can be called.

## Example

```pike
int main() { int count = 1; return count(); }
```

## What to do

Remove the parentheses, or call what you meant to.

```pike
int main() { int count = 1; return count; }
```
