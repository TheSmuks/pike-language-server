# syntax-error

```text
syntax error, unexpected TOK_RETURN, expecting TOK_LEX_EOF or ';'
```

The text is not Pike at this place. `TOK_` names in the message are kinds of tokens: `TOK_IDENTIFIER` is a name, `TOK_LEX_EOF` the end of the file. Pike 8.0.1956 does not name the token:

```text
syntax error
```

The server then marks the token where its own parser met the error, which is usually the same one.

## Example

```pike
int main() { int one = 1 return one; }
```

## What to do

Look at the named or marked token and the one before it. A missing `;` is reported at the token after it.

```pike
int main() { int one = 1; return one; }
```
