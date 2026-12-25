# merge-conflict

```text
Merge conflict detected.
```

The markers of an unfinished merge are still in the file.

## Example

```pike
<<<<<<< HEAD
int count = 1;
=======
int count = 2;
>>>>>>> branch
```

## What to do

Choose one side and remove the lines with `<<<<<<<`, `=======` and `>>>>>>>`.

```pike
int count = 2;
```
