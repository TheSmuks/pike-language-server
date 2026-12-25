# void-call

```text
Calling a void expression.
```

What is called has no value: here it is the result of a function that returns `void`. When the name of the function is unknown, the message is a line of [undefined-identifier](./undefined-identifier.md) instead.

## Example

```pike
void counter() { }
int main() { return counter()(); }
```

## What to do

Call the function once, or let it return what is to be called.

```pike
function counter() { return sizeof; }
int main() { return counter()("abc"); }
```
