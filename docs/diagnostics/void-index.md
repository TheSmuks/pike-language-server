# void-index

```text
Indexing a void expression.
```

The expression before `[`, `->` or `.` has no value, because the function returns `void`.

## Example

```pike
void values() { }
int main() { return values()[0]; }
```

## What to do

Return a value from the function.

```pike
array(int) values() { return ({ 1 }); }
int main() { return values()[0]; }
```
