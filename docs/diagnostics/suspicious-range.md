# suspicious-range

```text
Range end is negative.
```

The range always gives an empty or an unchanged value.

## Example

```pike
array main(array values) { return values[..-1]; }
```

## What to do

Count from the end with `<`: `values[..<1]` leaves out the last element.

```pike
array main(array values) { return values[..<1]; }
```
