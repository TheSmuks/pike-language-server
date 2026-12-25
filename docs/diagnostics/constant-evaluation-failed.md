# constant-evaluation-failed

```text
Error evaluating constant.
```

Pike computes a `constant` while it compiles, and the computation failed.

## Example

```pike
constant third = ({ 1, 2 })[2];
```

## What to do

Correct the expression.

```pike
constant third = ({ 1, 2, 3 })[2];
```
