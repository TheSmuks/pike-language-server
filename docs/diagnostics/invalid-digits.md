# invalid-digits

```text
Illegal octal digit '8'.
```

A digit does not fit the number or the escape it stands in: 8 or 9 in an octal number, or too few hexadecimal digits after `\u`.

## Example

```pike
int answer = 089;
```

## What to do

Correct the digits. A number that begins with 0 is octal.

```pike
int answer = 89;
```
