# invalid-range

```text
Invalid range operation.
```

`[a..b]` works on strings, arrays and objects with a range operator, not on this value.

## Example

```pike
int main() { int number = 12; return number[0..1]; }
```

## What to do

Check the type of the value and of both ends.

```pike
string main() { string digits = "12"; return digits[0..1]; }
```
