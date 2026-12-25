# bad-assignment-type

```text
Bad type in assignment.
```

The value can never have the type of the variable. The message names both types.

## Example

```pike
int count = "3";
```

## What to do

Change the type of the variable, or convert the value.

```pike
int count = (int) "3";
```
