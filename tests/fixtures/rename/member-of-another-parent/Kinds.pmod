class A { int id = 1; }
class B { int fd = 7; int size() { return fd * 2; } }
class C { inherit A; inherit B; }
class D { int other = 5; }
