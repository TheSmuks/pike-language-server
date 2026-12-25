# macro-arguments

```text
Too few arguments to macro ADD, expected 2.
```

A macro is used with another number of arguments than it is defined with, or its closing parenthesis is missing.

## Example

```pike
#define ADD(a, b) ((a) + (b))
int sum = ADD(1);
```

## What to do

Pass as many arguments as the `#define` has.

```pike
#define ADD(a, b) ((a) + (b))
int sum = ADD(1, 2);
```
