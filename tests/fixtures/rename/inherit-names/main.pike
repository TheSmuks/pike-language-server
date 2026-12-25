inherit "base.pike" : base;
inherit Mod.Inner : inner;
inherit .Mod;
int size() { return base::size() + 1; }
int main() { write("%d %d %d %d\n", area(), inner::get(), v, free()); return 0; }
