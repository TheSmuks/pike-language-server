# unreachable-code

```text
Unreachable code
```

The statement stands after a `return`, `break` or `continue` in the same block, so it never runs. Pike does not warn about it.

## Example

```pike
int main() { return 0; write("done\n"); }
```

## What to do

Remove it, or move it above.

```pike
int main() { write("done\n"); return 0; }
```
