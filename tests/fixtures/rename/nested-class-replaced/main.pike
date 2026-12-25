class Base {
  class Row { int width = 1; int span() { return width; } }
  int measure() { return Row()->width + Row()->span(); }
}
class Wide {
  inherit Base;
  class Row { int width = 5; int span() { return width * 2; } }
}
class Apart { class Row { int width = 7; } }
int main() {
  write("%d %d %d\n", Base()->measure(), Wide()->measure(), Apart()->Row()->width);
  return 0;
}
