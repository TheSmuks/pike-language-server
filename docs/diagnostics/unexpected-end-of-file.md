# unexpected-end-of-file

```text
Unexpected end of file.
```

The file ends inside a declaration or a block.

## Example

```pike
int main() { return 1;
```

## What to do

Close what is open. Most often a `}` is missing.

```pike
int main() { return 1; }
```
