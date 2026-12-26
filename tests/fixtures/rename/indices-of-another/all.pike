int listed = 1;
class Shape { int sides = 4; int corners = 4; }
int main() {
  Shape shape = Shape();
  foreach (sort(indices(shape)), string name) write("%s=%d\n", name, shape[name]);
  mapping ages = ([ "ann": 3 ]);
  foreach (indices(ages), string who) write("%s %d\n", who, listed);
  return 0;
}
