# unused-suppression

A comment that suppresses a code has nothing to suppress, or names a code that does not exist.

## What to do

Remove the comment, or the code from its list. A comment that works stands alone on its line, with one or more [codes](README.md):

- `// pike-lsp: ignore-next-line unused-local` is about the next line.
- `// pike-lsp: ignore-file unused-parameter, missing-return` is about the whole file.
