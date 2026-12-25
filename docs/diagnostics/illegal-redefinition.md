# illegal-redefinition

```text
Illegal to redefine inherited variable size with different type.
```

A symbol is redefined as another kind of thing: a variable as a constant, an inherited function as a variable, a variable with another type.

## Example

```pike
class Base { int size; }
class Box { inherit Base; string size; }
```

## What to do

Give it another name, or keep its kind and type.

```pike
class Base { int size; }
class Box { inherit Base; string label; }
```
