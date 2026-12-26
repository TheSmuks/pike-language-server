// What the code before a member access says the receiver holds (ADR 0067):
// the last assignment, a passed type check, and the keys of a mapping.
// Runs, and prints which member each access reached.

class Animal {
  string species() { return "animal"; }
}

class Dog {
  inherit Animal;
  string woof() { return "woof"; }
}

class Cat {
  inherit Animal;
  string purr() { return "purr"; }
}

string last_assignment() {
  object pet = Cat();
  pet = Dog();
  return pet->woof();
}

string refined_declaration() {
  Animal pet;
  pet = Dog();
  return pet->woof() + pet->species();
}

string by_foreach() {
  object pet = Cat();
  string heard = "";
  foreach (({ Dog(), Dog() }), pet) {
    Dog one = pet;
    heard += one->woof();
  }
  return heard;
}

string either_branch(int flag) {
  object pet = Cat();
  if (flag) {
    pet = Dog();
    return pet->woof();
  }
  return pet->purr();
}

string checked(mapping|Dog pet) {
  if (mappingp(pet)) {
    return pet->noise;
  }
  return pet->woof();
}

string early_exit(mapping|Dog pet) {
  if (!mappingp(pet)) return pet->woof();
  pet->noise = pet->noise || "none";
  return pet->noise;
}

string mapping_keys(mapping args) {
  args->heading = args["heading"] || "untitled";
  if (args->copies && args["copies"] > 1) args["content-type"] = "many";
  return args->heading + args->copies + (args["content-type"] || "one");
}

string checked_keys(mixed options) {
  if (!mappingp(options)) return "none";
  options->nesting = 2;
  return "nesting " + options->nesting;
}

string text_has_no_members(int flag) {
  mixed pet = Dog();
  if (flag) pet = "text";
  if (stringp(pet)) {
    mixed problem = catch { pet->woof(); };
    return problem ? "no-members" : "members";
  }
  return pet->woof();
}

int main() {
  write("%s\n", ({
  last_assignment(), refined_declaration(), by_foreach(), either_branch(0), either_branch(1),
      checked(([ "noise": "quack" ])), checked(Dog()), early_exit(([])), early_exit(Dog()),
      mapping_keys(([ "copies": 2 ])), checked_keys(([])), checked_keys("text"),
      text_has_no_members(0), text_has_no_members(1),
  }) * " ");
  return 0;
}
