// The preprocessor joins what stands between the arrow and the name.
class Box { int age = 7; }
int age = 4;
#define SPACES(o) o->                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        age
#define NEXT_LINE(o) o-> \
  age
#define COMMENT(o) o-> /* a comment */ age
#define BOTH(o) o /* one */ -> /* two */ \
  /* three */ age
#define OWN(n) (n + /* no arrow here -> */ age)
int main() {
  Box b = Box();
  write("%d %d %d %d %d %d\n", SPACES(b), NEXT_LINE(b), COMMENT(b), BOTH(b), OWN(1), age);
  return 0;
}
