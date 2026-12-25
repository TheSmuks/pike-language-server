# unterminated-literal

```text
Newline in string.
```

A string or character has no closing quote on its line.

## Example

```pike
string name = "Pike;
```

## What to do

Add the quote. A string over several lines is written `#"..."`.

```pike
string name = "Pike";
```
