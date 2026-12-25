# bad-format-string

```text
Error in format string, z is not a format.
```

The format string of `sprintf`, `write`, `sscanf` or a relative has a code Pike does not know.

## Example

```pike
string main() { return sprintf("%z", 1); }
```

## What to do

Correct the code after `%`. A percent sign itself is written `%%`.

```pike
string main() { return sprintf("%d", 1); }
```
