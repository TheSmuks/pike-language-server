# no-such-label

```text
No surrounding statement labeled outer.
```

`break` or `continue` names a label that no statement around it has.

## Example

```pike
int main() { for (int i = 0; i < 3; i++) { break outer; } return 0; }
```

## What to do

Correct the label, or put it before the loop you mean.

```pike
int main() { outer: for (int i = 0; i < 3; i++) { break outer; } return 0; }
```
