class Row { int n = 1; int own() { return n; } }
class Table { class Row { int n = 7; } }
class Sheet { inherit Table; int f() { Row r = Row(); return r->n; } }
class Plain { int f() { Row r = Row(); return r->n + r->own(); } }
class Deep { inherit Sheet; int g() { Row r = Row(); return r->n * 2; } }
class Outer { inherit Table; class In { int h() { Row r = Row(); return r->n * 3; } } }
int main() {
  write("%d %d %d %d\n", Sheet()->f(), Plain()->f(), Deep()->g(), Outer()->In()->h());
  return 0;
}
