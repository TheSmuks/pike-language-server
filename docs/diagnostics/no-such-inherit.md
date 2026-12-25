# no-such-inherit

```text
No inherit or surrounding class Base.
```

The name before `::` is neither something this class inherits nor a class around it.

## Example

```pike
int main() { return Base::main(); }
```

## What to do

Use the name of the `inherit`, or give it one: `inherit Stdio.File : file;`.

```pike
inherit Stdio.File : file;
int main() { return !file::read; }
```
