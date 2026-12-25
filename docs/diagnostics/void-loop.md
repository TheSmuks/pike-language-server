# void-loop

```text
foreach(): Looping over a void expression.
```

`foreach` has nothing to loop over, because the function returns `void`.

## Example

```pike
void numbers() { }
int main() { foreach (numbers(), int number) return number; return 0; }
```

## What to do

Return an array, a mapping or another value to loop over.

```pike
array(int) numbers() { return ({ 1 }); }
int main() { foreach (numbers(), int number) return number; return 0; }
```
