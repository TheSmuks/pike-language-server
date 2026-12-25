# void-cast

```text
Casting a void expression
```

There is no value to cast, or the cast is to `void`.

## Example

```pike
void reset() { }
int main() { (int) reset(); return 0; }
```

## What to do

Remove the cast.

```pike
void reset() { }
int main() { reset(); return 0; }
```
