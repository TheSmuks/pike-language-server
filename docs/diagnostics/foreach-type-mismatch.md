# foreach-type-mismatch

```text
Type mismatch for index in foreach().
```

The loop variable cannot hold the index or the value it is given.

## Example

```pike
int main() { foreach (([ 1: "a" ]); string key; string value) return sizeof(key + value); }
```

## What to do

Give the variable the type of the index or value.

```pike
int main() { foreach (([ 1: "a" ]); int key; string value) return key + sizeof(value); }
```
