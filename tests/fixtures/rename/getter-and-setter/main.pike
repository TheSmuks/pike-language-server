class Money {
  private int cents = 150;
  int `total() { return cents; }
  void `total=(int v) { cents = v; }
  int `[](int i) { return cents + i; }
}
int main() { Money m = Money(); m->total = m->total + 5; write("%d %d\n", m->total, m[1]); return 0; }
