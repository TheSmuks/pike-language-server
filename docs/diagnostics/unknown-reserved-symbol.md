# unknown-reserved-symbol

```text
Unknown reserved symbol __size__.
```

Names that begin and end with two underscores belong to Pike, and Pike has none called this.

## Example

```pike
int main() { return __size__; }
```

## What to do

Use one that exists, such as `__FILE__` or `this_program`, or rename your own symbol.

```pike
int size = 1;
int main() { return size; }
```
