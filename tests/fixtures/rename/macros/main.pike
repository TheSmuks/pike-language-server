#define TWICE(x) ((x) + (x))
#define FIELD(o, f) ((o)->f)
#define SUM(a, b) \
  ((a) + \
   (b) + base_sum)
#define ANSWER 42
int base_sum = 100;
int count = 3;
class Row { int width = 6; int height = 2; }
int main() {
  Row r = Row();
  write("%d %d %d %d %d\n", TWICE(count), FIELD(r, width), SUM(1, 2), ANSWER, r->height);
  return 0;
}
