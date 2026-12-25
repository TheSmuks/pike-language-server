# void-call

```text
Calling a void expression.
```

What is called has no value. After an undefined name Pike says this too; it is then part of that message.

## Example

```pike
void reset() { }
int main() { reset()(); return 0; }
```

## What to do

Call the function once, or return a function from it.

```pike
void reset() { }
int main() { reset(); return 0; }
```
