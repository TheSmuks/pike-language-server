# illegal-lvalue

```text
Illegal lvalue.
```

What stands on the left of `=`, or beside `++`, cannot be assigned to.

## Example

```pike
int size() { return 1; }
int main() { size() = 2; return 0; }
```

## What to do

Assign to a variable or to an element.

```pike
int size = 1;
int main() { size = 2; return size; }
```
