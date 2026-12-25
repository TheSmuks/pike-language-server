# deprecated-keyword

```text
Keyword static is deprecated in favour of 'protected'.
```

Pike 8 renamed two modifiers: `static` to `protected` and `nomask` to `final`.

## Example

```pike
static int count;
```

## What to do

Use the new word. Editors that show quick fixes do it for you.

```pike
protected int count;
```
