# return-without-value

```text
Must return a value for a non-void function.
```

The function declares a type, and `return;` gives no value.

## Example

```pike
int main() { return; }
```

## What to do

Return a value, or declare the function `void`.

```pike
void main() { return; }
```
