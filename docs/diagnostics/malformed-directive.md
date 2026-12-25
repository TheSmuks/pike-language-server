# malformed-directive

```text
#ifdef what?
```

A part of the directive is missing, or stands in a wrong place.

## Example

```pike
#ifdef
int count;
#endif
```

## What to do

Add what the message asks for.

```pike
#ifdef DEBUG
int count;
#endif
```
