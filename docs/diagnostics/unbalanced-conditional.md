# unbalanced-conditional

```text
End of file while searching for #endif.
```

An `#if` has no `#endif`, or an `#endif`, `#else` or `#elif` has no `#if`.

## Example

```pike
#if constant(Stdio)
int files = 1;
```

## What to do

Add or remove the directive.

```pike
#if constant(Stdio)
int files = 1;
#endif
```
