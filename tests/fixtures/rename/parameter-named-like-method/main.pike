class Pile {
  int items = 3;
  int size() { return items; }
  int scaled(int size) { return size * this->size(); }
  int again(int size) { return size + this_object()->size() + this_program()->size(); }
}
int main() { Pile p = Pile(); write("%d %d %d\n", p->size(), p->scaled(2), p->again(1)); return 0; }
