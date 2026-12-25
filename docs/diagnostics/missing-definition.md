# missing-definition

```text
Missing definition for local function step.
```

A `private` function is declared without a body, and no body follows.

## Example

```pike
class Counter { int next() { return step(); } private int step(); }
```

## What to do

Add the body, or remove the declaration.

```pike
class Counter { int next() { return step(); } private int step() { return 1; } }
```
