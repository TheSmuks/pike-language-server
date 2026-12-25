# missing-token

```text
Missing ')'.
```

A `;`, a bracket or another token is missing. When Pike says so at the end of the file, a `{` further up was never closed.

## Example

```pike
int main() { array a = ({ 1 }; return sizeof(a); }
```

## What to do

Add the token. The message about a brace also names the line of the open one.

```pike
int main() { array a = ({ 1 }); return sizeof(a); }
```
