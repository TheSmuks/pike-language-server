# program-not-found

```text
Error finding program
```

The file named by a string, as in `inherit "file.pike"`, was not found. When it was found and has errors, the message is [Compilation failed](./compilation-failed.md).

## Example

```pike
inherit "no_such_file.pike";
```

## What to do

Check the path. It is looked up beside the file first, then on the program path (`programPaths`).
