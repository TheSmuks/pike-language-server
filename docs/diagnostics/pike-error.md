# pike-error

```text
Assertion failed: one is smaller
```

An error whose message belongs to no family the server knows. Often it was thrown while Pike computed a value at compile time.

## Example

```pike
int main() { _Static_assert(1 > 2, "one is smaller"); return 0; }
```

## What to do

Read the message. If it is one of Pike's own, please [report it](https://github.com/TheSmuks/pike-language-server/issues) so that it gets a code.
