# missing-argument-name

```text
Missing name for argument 0.
```

An argument of a function with a body has a type and no name.

## Example

```pike
int size(int) { return 1; }
```

## What to do

Name it.

```pike
int size(int value) { return 1; }
```
