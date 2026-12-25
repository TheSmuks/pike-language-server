# foreach-maybe-array

```text
Argument 1 to foreach() is not always an array.
```

Under `#pragma strict_types`: the value may be something else than an array when the loop starts.

## Example

```pike
#pragma strict_types
void show(int|array(int) numbers) { foreach (numbers, int number) write("%d\n", number); }
```

## What to do

Check with `arrayp()` first, or declare a narrower type.

```pike
#pragma strict_types
void show(array(int) numbers) { foreach (numbers, int number) write("%d\n", number); }
```
