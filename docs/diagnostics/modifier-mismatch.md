# modifier-mismatch

```text
Modifier mismatch for variable size.
```

The getter and the setter of one variable have different modifiers.

## Example

```pike
protected int `size() { return 1; }
public void `size=(int value) { }
```

## What to do

Give both the same.

```pike
int `size() { return 1; }
void `size=(int value) { }
```
