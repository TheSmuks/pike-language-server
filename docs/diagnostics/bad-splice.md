# bad-splice

```text
Bad argument to splice operator.
```

`@` turns an array into arguments, and the value is not an array.

## Example

```pike
int sum(int ... numbers) { return sizeof(numbers); }
int main() { return sum(@5); }
```

## What to do

Pass the value itself, or an array.

```pike
int sum(int ... numbers) { return sizeof(numbers); }
int main() { return sum(@({ 5 })); }
```
