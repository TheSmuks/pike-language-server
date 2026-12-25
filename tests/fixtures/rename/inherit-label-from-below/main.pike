inherit "mid.pike";
class Whole { inherit low::Part; }
class Inner { int ask() { return low::rate(); } }
class Near { inherit "side.pike"; int ask() { return low::rate(); } }
int main() {
  write("%d %d %d %d\n", low::rate(), Inner()->ask(), Near()->ask(), Whole()->size);
  return 0;
}
