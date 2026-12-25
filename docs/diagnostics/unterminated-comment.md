# unterminated-comment

```text
End of file in comment.
```

A `/*` comment has no `*/`.

## Example

```pike
int count; /* the number of files
```

## What to do

Close it.

```pike
int count; /* the number of files */
```
