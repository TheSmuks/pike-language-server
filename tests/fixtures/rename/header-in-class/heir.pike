inherit "base.pike";
class Two { inherit One; int sum() { return val + twice(); } }
class Three { inherit One; int twice() { return 50; } }
