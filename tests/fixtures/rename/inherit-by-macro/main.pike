#define BASE "base.pike"
inherit BASE;
class Own { int own() { return 1; } }
int main() {
  write("%d %d %s %d\n", helper(), limit, reverse("ab"), Own()->own());
  return 0;
}
