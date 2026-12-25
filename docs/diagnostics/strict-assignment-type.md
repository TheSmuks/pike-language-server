# strict-assignment-type

```text
An expression of type mixed cannot be assigned to a variable of type int.
```

Under `#pragma strict_types`: the value may have another type than the variable. Pike checks it when the program runs.

## Example

```pike
#pragma strict_types
int main() { mixed value = 1; int count = value; return count; }
```

## What to do

Declare a narrower type for the value, or say which type it has with a soft cast: `[int] value`.

```pike
#pragma strict_types
int main() { mixed value = 1; int count = [int] value; return count; }
```
