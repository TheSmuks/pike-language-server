//! Which of the programs on standard input Pike compiles: a JSON list of texts
//! in, a list of 0 and 1 out.

class Quiet {
  int fatal = 0;
  void compile_error(string file, int line, string message) { fatal = 1; }
  void compile_warning(string file, int line, string message) {}
}

int main() {
  array(int) compiled = ({});
  foreach (Standards.JSON.decode(Stdio.stdin->read()), string text) {
    Quiet handler = Quiet();
    mixed problem = catch { compile_string(text, "sample.pike", handler); };
    compiled += ({ !problem && !handler->fatal });
  }
  write("%s", Standards.JSON.encode(compiled));
  return 0;
}
