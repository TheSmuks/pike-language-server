typedef int|string Key;
typedef function(int:int) Step;
class Named(string name) { string shout() { return upper_case(name); } }
variant string kind(int k) { return "int"; }
variant string kind(string k) { return "string"; }
int add_one(int n) { return n + 1; }
int main() {
  Key k = 1; Step step = add_one; object(Named) o = Named("ab");
  write("%s %s %d %s %s\n", kind(k), kind("x"), step(1), o->shout(), o->name);
  return 0;
}
