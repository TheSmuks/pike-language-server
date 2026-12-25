class Countdown {
  int from;
  void create(int n) { from = n; }
  class Walker {
    int at;
    void create(int n) { at = n; }
    int `!() { return at <= 0; }
    int index() { return from - at; }
    int value() { return at; }
    int next() { return --at > 0; }
    void `+=(int steps) { at -= steps; }
  }
  Walker _get_iterator() { return Walker(from); }
}
int main() {
  array(string) seen = ({});
  foreach (Countdown(3); int index; int value) seen += ({ index + ":" + value });
  Countdown.Walker w = Countdown(2)->Walker(2);
  write("%s %d %d\n", seen * ",", w->index(), w->value());
  return 0;
}
