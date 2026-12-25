# illegal-character

```text
Illegal character '$' (0x24)
```

The character has no meaning in Pike outside strings and comments.

## Example

```pike
int count = 1 $ 2;
```

## What to do

Remove it. It is often left over from a paste or from another language.

```pike
int count = 1 + 2;
```
