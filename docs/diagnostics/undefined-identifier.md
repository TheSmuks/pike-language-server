# undefined-identifier

```text
Undefined identifier coutner.
```

The name is not declared here, not inherited, and not known to Pike.

## Example

```pike
int main() { return coutner; }
```

## What to do

Correct the spelling, declare the name, or `import` or `inherit` what provides it. Editors that show quick fixes offer near spellings and imports.

```pike
int counter = 1;
int main() { return counter; }
```
