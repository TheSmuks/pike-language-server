class Handler {
  array(string) errors = ({});
  array(string) warnings = ({});
  void compile_error(string file, int line, string msg) { errors += ({ msg }); }
  void compile_warning(string file, int line, string msg) { warnings += ({ msg }); }
}
int main() {
  Handler h = Handler();
  mixed err = catch (compile_string("int f() { return nope; }", "x.pike", h));
  write("%d %d %d\n", !!err, sizeof(h->errors) > 0, sizeof(h->warnings) > 0);
  return 0;
}
