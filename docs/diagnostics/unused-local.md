# unused-local

```text
Unused local variable leftover.
```

A local variable is declared and never used. Pike warns when nothing is stored in it either, and below `#pragma strict_types` in every case; the server always fades it in the editor.

## Example

```pike
int main() { int leftover; return 0; }
```

## What to do

Remove it, or begin its name with `_`, which hides the faded text but not Pike's warning.

```pike
int main() { return 0; }
```
