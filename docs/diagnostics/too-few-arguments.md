# too-few-arguments

```text
Too few arguments to add (got 1).
```

A required argument is missing.

## Example

```pike
int add(int a, int b) { return a + b; }
int main() { return add(1); }
```

## What to do

Add it. In the function, `int|void` makes an argument optional.

```pike
int add(int a, int b) { return a + b; }
int main() { return add(1, 2); }
```
