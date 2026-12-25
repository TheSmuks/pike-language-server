# deprecated

```text
Calling a deprecated value.
```

The symbol is marked `__deprecated__`: its author wants you to use something else. The server adds the name to the message.

A symbol with `//! @deprecated` directly above it is marked too, as a hint: Pike does not read documentation.

## Example

```pike
__deprecated__ int old_size() { return 1; }
int main() { return old_size(); }
```

## What to do

Look in its documentation for the replacement. `#pragma no_deprecation_warnings` turns Pike's warning off for the file.

```pike
int size() { return 1; }
int main() { return size(); }
```
