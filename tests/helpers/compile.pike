//! Compiles, and on request runs, the programs given as JSON on standard input:
//! an array of { source, file, modules, run, secondsMax }. Prints for each the compiler's messages in
//! the order Pike raises them, and what running it wrote.
//!
//! `file` is where the source would stand, so that relative names resolve.
//! `modules` is a folder of modules, as with `pike -M`; it stays for the next program.

constant RUN_SECONDS_MAX = 5; // Unless the program says `secondsMax`.

class Collector {
  array(mapping) messages = ({});
  void compile_error(string file, int line, string message) {
    messages += ({ ([ "severity": "error", "file": file, "line": line, "message": message ]) });
  }
  void compile_warning(string file, int line, string message) {
    messages += ({ ([ "severity": "warning", "file": file, "line": line, "message": message ]) });
  }
}

//! Output and result of `main()`, run in a child so that it cannot disturb
//! the next program. A program that never ends is killed by its alarm.
string run(program compiled, int secondsMax) {
  Stdio.File reader = Stdio.File();
  Stdio.File writer = reader->pipe(Stdio.PROP_IPC);
  object child = fork();
  if (!child) {
    alarm(secondsMax);
    writer->dup2(Stdio.stdout);
    writer->dup2(Stdio.stderr);
    mixed result;
    mixed failure = catch {
      object instance = compiled();
      result = instance->main ? instance->main(1, ({ "program" })) : "no main()";
    };
    write("\nresult: %O", failure ? describe_error(failure) : result);
    _exit(0);
  }
  writer->close();
  string output = reader->read();
  int status = child->wait();
  return output + (status ? sprintf("\nstatus: %d", status) : "");
}

int main() {
  array results = ({});
  foreach (Standards.JSON.decode(Stdio.stdin.read()); int i; mapping item) {
    Collector collector = Collector();
    program compiled;
    if (item->modules) add_module_path(item->modules);
    mixed failure = catch {
      compiled = compile_string(item->source, item->file || sprintf("probe%d.pike", i), collector);
    };
    if (failure && !sizeof(collector->messages))
      collector->compile_error("", 0, "compile_string threw: " + describe_error(failure));
    mapping result = ([ "messages": collector->messages ]);
    if (item->run && compiled) result->output = run(compiled, item->secondsMax || RUN_SECONDS_MAX);
    results += ({ result });
  }
  write("%s\n", string_to_utf8(Standards.JSON.encode(results)));
  return 0;
}
