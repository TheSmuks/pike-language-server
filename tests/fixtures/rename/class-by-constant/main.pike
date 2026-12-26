class First { int one() { return 1; } int both() { return 3; } }
class Second { int two() { return 2; } int both() { return 4; } }
constant Alias = Second;
constant Again = Alias;
class Kid { inherit Alias; int h() { return two() + ::both(); } }
class Grandkid { inherit Again; int h() { return two() * 10; } int both() { return 5; } }
int main() {
  Alias a = Alias();
  write("%d %d %d %d\n", Kid()->h(), Grandkid()->h(), Grandkid()->both(), a->two());
  return 0;
}
