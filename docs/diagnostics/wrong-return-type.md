# wrong-return-type

```text
Wrong return type.
```

The value after `return` does not have the type the function declares.

## Example

```pike
int main() { return "done"; }
```

## What to do

Return a value of the declared type, or change the declaration.

```pike
int main() { return 0; }
```
