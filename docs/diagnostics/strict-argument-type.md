# strict-argument-type

```text
Type mismatch in argument 1 to double_it.
```

Under `#pragma strict_types`: the argument may have another type than the function takes.

## Example

```pike
#pragma strict_types
int double_it(int x) { return x * 2; }
int main() { mixed value = 1; return double_it(value); }
```

## What to do

Declare a narrower type for the value, or say which type it has with a soft cast: `[int] value`.

```pike
#pragma strict_types
int double_it(int x) { return x * 2; }
int main() { mixed value = 1; return double_it([int] value); }
```
