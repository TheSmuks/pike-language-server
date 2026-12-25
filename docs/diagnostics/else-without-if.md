# else-without-if

```text
else without if.
```

An `else` has no `if` directly before it. A `;` after the `if` condition is a common cause.

## Example

```pike
int main(int n) { if (n) n++; n++; else n--; return n; }
```

## What to do

Remove the `;`, or put braces around the statements of the `if`.

```pike
int main(int n) { if (n) { n++; n++; } else n--; return n; }
```
