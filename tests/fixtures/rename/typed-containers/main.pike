class Shape { int side = 2; }
class Point { int x = 1; int y = 3; int sum() { return x + y; } }
typedef array(Point) Spots;
typedef mapping(string:Point) PointMap;
int main() {
  mapping(string:Shape) named = ([ "a": Shape() ]);
  Spots list = ({ Point() });
  PointMap table = ([ "a": Point() ]);
  array(Point) arr = ({ Point(), Point() });
  write("%d %d %d %d\n", named->a->side, list[0]->x, table->a->sum(), `+(@arr->sum()));
  return 0;
}
