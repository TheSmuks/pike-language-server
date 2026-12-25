# invalid-soft-cast

```text
Soft cast of int to string isn't a valid cast.
```

`[type] value` only tells the compiler a type, and the value can never have it.

## Example

```pike
string main() { int number = 1; return [string] number; }
```

## What to do

Use a real cast, `(type) value`, to convert the value.

```pike
string main() { int number = 1; return (string) number; }
```
