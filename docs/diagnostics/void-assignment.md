# void-assignment

```text
Assigning a void expression.
```

The expression on the right has no value, because the function returns `void`.

## Example

```pike
void reset() { }
int main() { int done = reset(); return done; }
```

## What to do

Return a value from the function, or do not assign it.

```pike
int reset() { return 1; }
int main() { int done = reset(); return done; }
```
