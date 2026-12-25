# void-return

```text
Returning a void expression. Converted to zero.
```

The function returns the result of a `void` function. Pike returns 0.

## Example

```pike
void reset() { }
int main() { return reset(); }
```

## What to do

Return a value, or call the function on a line of its own.

```pike
void reset() { }
int main() { reset(); return 0; }
```
