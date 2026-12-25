# program-not-found

```text
Error finding program
```

The file named by a string, as in `inherit "file.pike"`, was not found or did not compile.

## Example

```pike
inherit "no_such_file.pike";
```

## What to do

Check the path. It is looked up beside the file first, then on the program path (`programPaths`).
