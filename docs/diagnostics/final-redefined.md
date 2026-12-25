# final-redefined

```text
Illegal to redefine 'final' function size.
```

A class defines a symbol that the class it inherits marks `final`.

## Example

```pike
class Base { final int size() { return 1; } }
class Box { inherit Base; int size() { return 2; } }
```

## What to do

Give it another name.

```pike
class Base { int size() { return 1; } }
class Box { inherit Base; int size() { return 2; } }
```
