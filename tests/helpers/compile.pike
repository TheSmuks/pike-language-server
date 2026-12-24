//! Compiles the programs given as a JSON array of strings on standard input.
//! Prints, for each, the compiler's messages in the order Pike raises them.

class Collector {
  array(mapping) messages = ({});
  void compile_error(string file, int line, string message) {
    messages += ({ ([ "severity": "error", "line": line, "message": message ]) });
  }
  void compile_warning(string file, int line, string message) {
    messages += ({ ([ "severity": "warning", "line": line, "message": message ]) });
  }
}

int main() {
  array(string) sources = Standards.JSON.decode(Stdio.stdin.read());
  array results = ({});
  foreach (sources; int i; string source) {
    Collector collector = Collector();
    mixed failure = catch { compile_string(source, sprintf("probe%d.pike", i), collector); };
    if (failure && !sizeof(collector->messages))
      collector->compile_error("", 0, "compile_string threw: " + describe_error(failure));
    results += ({ collector->messages });
  }
  write("%s\n", Standards.JSON.encode(results));
  return 0;
}
