# void-cast

```text
Casting a void expression
```

There is no value to cast, or the cast is to `void`.

## Example

```pike
void reset() { }
int main() { int done = (int) reset(); return done; }
```

## What to do

Remove the cast.

```pike
int reset() { return 1; }
int main() { int done = reset(); return done; }
```
