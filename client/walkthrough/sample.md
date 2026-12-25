# A sample

```pike
class Greeter {
  string name = "world";
  string greet(string greeting) { return greeting + ", " + name; }
}

int main() {
  Greeter g = Greeter();
  write(g->greet("Hello") + "\n");
  return 0;
}
```

Things to try:

1. Hover over `greet` to see its signature.
2. Type `g->` on a new line to get `name` and `greet`.
3. Ctrl+click `Greeter` to jump to the class.
4. Misspell `write`, and the compiler's error appears under it.
