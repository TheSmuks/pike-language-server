import Shapes;
program kind = Dog;
Dog pet = Dog(7);
array(Dog) pack = ({ Dog(), pet });
int sides(Shapes.Square|void s) { return s ? s->side : Shapes.SIDES; }
class Tile { inherit Shapes.Square; }
class Typed { Shapes.Square inner = Shapes.Square(); mapping(string:Dog) by_name = ([ "Dog": pet ]); }
#define COUNT() Shapes.count()
int main() {
  write("%d %d %d %s\n", count(), COUNT(), sides(Square()), kind()->bark());
  write("%d %d %s %d\n", `+(@pack->age), Tile()->side, ((program)"puppy.pike")()->bark(), Typed()->by_name->Dog->age);
  write("%d %d\n", sides(), object_program(pet) == Dog);
  return 0;
}
#if constant(Shapes.count)
int has_count() { return 1; }
#endif
