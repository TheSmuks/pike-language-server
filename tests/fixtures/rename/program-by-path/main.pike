object typed() { return ((program)"a.pike")(); }
int main() {
  object c = ((program)"c.pike")();
  write("%d %d %d\n", c->sum(), typed()->both(), typed()->base_total() + 2);
  return 0;
}
