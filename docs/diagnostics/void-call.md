# void-call

```text
Calling a void expression.
```

What is called has no value. Often the name before it is undefined, which is reported on the same line.

## Example

```pike
int main() { return coutner(); }
```

## What to do

Correct the name.

```pike
int counter() { return 1; }
int main() { return counter(); }
```
