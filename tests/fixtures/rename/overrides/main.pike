class Animal { string sound() { return "?"; } string say() { return sound() + "!"; } }
class Dog { inherit Animal; string sound() { return "woof"; } }
class Cat { inherit Animal; string sound() { return "meow" + ::sound(); } }
class Radio { string sound() { return "hiss"; } }
string hear(Dog|Radio either) { return either->sound(); }
int main() {
  array(Animal) all = ({ Dog(), Cat() });
  write("%s %s %s\n", all->say() * ",", Radio()->sound(), hear(Dog()) + hear(Radio()));
  return 0;
}
