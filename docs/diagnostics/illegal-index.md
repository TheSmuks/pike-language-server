# illegal-index

```text
Indexing on illegal type.
```

The value cannot be indexed, or not with an index of this type.

## Example

```pike
int first(float number) { return number[0]; }
```

## What to do

Check both types in the message.

```pike
int first(array(int) numbers) { return numbers[0]; }
```
