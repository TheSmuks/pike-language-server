# duplicate-definition

```text
Identifier count defined twice.
```

The name, or the label, is defined twice in one scope.

## Example

```pike
int count;
int count;
```

## What to do

Rename or remove one of them.

```pike
int count;
```
