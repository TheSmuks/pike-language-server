# syntax-error

```text
syntax error, unexpected TOK_RETURN, expecting TOK_LEX_EOF or ';'
```

The text is not Pike at this place. `TOK_` names in the message are kinds of tokens: `TOK_IDENTIFIER` is a name, `TOK_LEX_EOF` the end of the file.

## Example

```pike
int main() { int one = 1 return one; }
```

## What to do

Look at the named token and the one before it. A missing `;` is reported at the token after it.

```pike
int main() { int one = 1; return one; }
```
