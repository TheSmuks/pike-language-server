# redundant-soft-cast

```text
Soft cast to int is a noop.
```

`[type] value` names the type the value already has.

## Example

```pike
int main() { int number = 1; return [int] number; }
```

## What to do

Remove the soft cast.

```pike
int main() { int number = 1; return number; }
```
