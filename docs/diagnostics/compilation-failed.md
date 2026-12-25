# compilation-failed

```text
Compilation failed.
```

A file that this one inherits or uses was found, but has errors of its own.

## Example

```pike
inherit "broken.pike";
```

where `broken.pike` is

```pike broken.pike
int f() { return nope; }
```

## What to do

Correct the errors in the other file. The message goes away when that file compiles.
