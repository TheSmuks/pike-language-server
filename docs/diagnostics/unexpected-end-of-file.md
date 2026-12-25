# unexpected-end-of-file

```text
Unexpected end of file.
```

The file ends where a statement or a declaration should still come. When a `}` is missing, the message is a line of [missing-token](./missing-token.md) instead.

## Example

```pike
int main() { if (1)
```

## What to do

Finish the statement, and close the blocks around it.

```pike
int main() { if (1) return 1; return 0; }
```
