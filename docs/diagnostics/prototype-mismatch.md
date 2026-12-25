# prototype-mismatch

```text
Prototype doesn't match for function size.
```

The function is declared twice with different types: once without a body, once with it.

## Example

```pike
int size(int a);
string size(string a) { return a; }
```

## What to do

Make both declarations the same.

```pike
int size(int a);
int size(int a) { return a; }
```
