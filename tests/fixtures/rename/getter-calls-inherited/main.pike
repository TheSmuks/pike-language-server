class Temp {
  int `degrees() { return 1; }
  int stored = 2;
  int `level() { return stored; }
  void `level=(int to) { stored = to; }
}
class Oven {
  inherit Temp : base;
  int `degrees() { return ::`degrees() + base::`degrees() + 100; }
  int `level() { return ::`level() * 10; }
  void `level=(int to) { ::`level=(to + 1); }
}
int main() {
  Oven oven = Oven();
  oven->level = 4;
  write("%d %d\n", oven->degrees, oven->level);
  return 0;
}
