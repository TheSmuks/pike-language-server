class Greeter {
  string name = "world";
  string greet(string greeting) { return greeting + ", " + name; }
}

int main() {
  Greeter g = Greeter();
  write(g->greet("Hello") + "\n");
  return 0;
}
