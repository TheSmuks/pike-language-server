# automap-non-array

```text
[*] on non-array.
```

`[*]` works on each element of an array, and the value is not one.

## Example

```pike
int main() { int number = 1; return number[*]; }
```

## What to do

Remove `[*]`, or use an array.

```pike
array(int) main() { array(int) numbers = ({ 1 }); return numbers[*] + 1; }
```
