# void-condition

```text
Conditional expression is void.
```

The condition has no value, because the function returns `void`.

## Example

```pike
void ready() { }
int main() { if (ready()) return 1; return 0; }
```

## What to do

Return a value from the function, or test something else.

```pike
int ready() { return 1; }
int main() { if (ready()) return 1; return 0; }
```
