//! Common.pike — Shared Pike utilities for the LSP harness

//! "Pike v8.0 release 1116" as "8.0.1116", or "" when the text has another form.
//! The server compares the numbers, so a guess would draw a false warning.
string parse_version(string text) {
  string major, release;
  if (sscanf(text, "Pike v%s release %s", major, release) != 2) return "";
  return major + "." + release;
}

//! The running Pike's version in "X.Y.ZZZZ" format, or "" when it cannot be read.
string get_pike_version() { return parse_version(version()); }

//! CompilationHandler for capturing Pike compiler diagnostics
class DiagnosticHandler {
  array errors = ({});
  array warnings = ({});

  void compile_error(string file, int line, string msg) {
    errors += ({ ([ "file": file, "line": line, "message": msg ]) });
  }

  void compile_warning(string file, int line, string msg) {
    warnings += ({ ([ "file": file, "line": line, "message": msg ]) });
  }

  //! An exception that the text being compiled causes, such as a constant that
  //! cannot be computed. The compiler reports an error for it as well. Without
  //! this function the master prints the backtrace, which reads as a mistake
  //! in the worker. Zero lets the compiler report the exception's own message:
  //! that is needed for an error of cpp() or compile(), and doubles the others.
  int compile_exception(array|object trace) {
    return !(objectp(trace) && trace->is_cpp_or_compilation_error);
  }
}

//! Base name of a path, so a reported origin is machine-independent.
protected string base_name(string path) {
  if (!path) return 0;
  array parts = path / "/";
  return sizeof(parts) ? parts[-1] : path;
}

//! Origin filename, but ONLY when it differs from the file being compiled.
//!
//! A diagnostic raised inside an #include'd file carries THAT file's line
//! number. Dropping the filename left the server to publish it at that line of
//! the open document — unrelated code, or past the end of the file entirely.
//! Local diagnostics carry no "file" key at all, which keeps the common case
//! (and its golden snapshots) free of absolute, machine-specific paths.
protected string foreign_origin(mixed raw, string compiled_file) {
  string origin = base_name(raw["file"]);
  if (!origin || !compiled_file) return 0;
  return origin == base_name(compiled_file) ? 0 : origin;
}

protected constant CATEGORIES = ({
  ({ "Bad type in assignment", "type_mismatch" }),
  ({ "Wrong return type", "wrong_return_type" }),
  ({ "Undefined identifier", "undefined_identifier" }),
  ({ "Too few arguments", "wrong_arity" }),
  ({ "Too many arguments", "wrong_arity" }),
  ({ "syntax error", "syntax_error" }),
  ({ "Bad argument", "bad_argument" }),
  ({ "Unused local variable", "unused_variable" }),
});

//! Lines the compiler prints as messages of their own, below the one they belong to.
protected constant CONTINUATIONS = ({
  "Index   : ", "Indexed module was: ", "Opening '", "(You probably have a cyclic",
  // Printed only when nothing was wrong before the constant was computed.
  "Error in constant definition.", "Error in enum definition.",
});

protected string without_period(string type) {
  return has_suffix(type, ".") ? type[..<1] : type;
}

//! What the compiler prints when a file that this one uses does not compile.
//! The last comes with the call stack of this process, which says nothing.
protected constant LOADING_FAILED = ({ "Compilation failed.", "Cpp() failed", "Cast \"" });

//! Take the errors of the file that did not compile off the end of `heads`:
//! the compiler prints them right before it says why it stopped. They become
//! lines of that message, each with the path of its file.
protected array(array(mapping)) take_foreign_errors(array(mapping) heads, string|void own_file) {
  int end = sizeof(heads) && heads[-1]["file"] == own_file ? sizeof(heads) - 1 : sizeof(heads);
  int start = end;
  while (start > 0 && heads[start - 1]["file"] && heads[start - 1]["file"] != own_file) start--;
  array(mapping) errors = ({});
  foreach (heads[start..end - 1], mapping head)
    errors += ({ head - ({ "related" }) }) + (head["related"] || ({}));
  return ({ heads[..start - 1] + heads[end..], errors });
}

//! One mapping per message, in the order the compiler printed them, each with
//! the lines that continue it: the types in "expected_type" and "actual_type",
//! the rest in "related".
//!
//! Only this order tells what a continuation belongs to. "Opening '{' was
//! here." has an earlier line than the "Missing '}'." it explains.
protected array(mapping) fold_continuations(array(mapping) raw, string severity,
                                            string|void compiled_file) {
  array(mapping) heads = ({});
  foreach (raw, mapping message) {
    string text = message["message"];
    mapping entry = ([ "line": message["line"], "message": text ]);
    string origin = foreign_origin(message, compiled_file);
    if (origin) entry["file"] = origin;
    mapping elsewhere = origin ? ([ "path": message["file"] ]) : ([]);

    if (Array.any(LOADING_FAILED, lambda(string start) { return has_prefix(text, start); })) {
      entry["message"] = (text / "\n")[0];
      [heads, array(mapping) errors] = take_foreign_errors(heads, origin);
      if (sizeof(errors)) entry["related"] = errors;
    } else if (sizeof(heads)) {
      mapping head = heads[-1];
      if (has_prefix(text, "Expected: ")) {
        head["expected_type"] = without_period(text[10..]);
        continue;
      }
      if (has_prefix(text, "Got     : ")) {
        head["actual_type"] = without_period(text[10..]);
        continue;
      }
      // Its "Got" follows. The text of a #warning may contain the words, but starts with a quote.
      if (text == "Function type:") continue;
      if (Array.any(CONTINUATIONS, lambda(string start) { return has_prefix(text, start); })) {
        head["related"] = (head["related"] || ({})) + ({ entry + elsewhere });
        continue;
      }
    }
    heads += ({ entry + ([ "severity": severity, "category": category_of(text) ]) + elsewhere });
  }
  return heads;
}

protected string category_of(string msg) {
  foreach (CATEGORIES, [string part, string category])
    if (has_value(msg, part)) return category;
  return "unknown";
}

//! The compiler's messages by line, errors first, otherwise in its own order.
array(mapping) normalize_diagnostics(array raw_errors, array raw_warnings,
                                     string|void compiled_file) {
  array(mapping) all = fold_continuations(raw_errors, "error", compiled_file)
    + fold_continuations(raw_warnings, "warning", compiled_file);
  // sort() may swap equals, so the place in the list is part of the key.
  // Only the lines of a failed compilation need more than the file's name.
  foreach (all, mapping d) m_delete(d, "path");
  array(int) keys = map(indices(all), lambda(int i) { return all[i]["line"] * sizeof(all) + i; });
  sort(keys, all);
  return all;
}

//! Must be what typeProbe.ts writes, before and after the expression.
constant TYPE_PROBE = "__pike_lsp_type";
constant PROBE_START = TYPE_PROBE + "(typeof(";
constant PROBE_END = ")),\"" + TYPE_PROBE + "\");})";

//! Members listed of one program, and characters of their names and types.
//! Pike's largest have a few hundred. The server takes a response of 1 MB.
constant MEMBERS_MAX = 2000;
constant MEMBERS_LENGTH_MAX = 400000;

//! The members, and `truncated` when there are more than fit an answer.
mapping members_of_program(program p) {
  mapping(string:mapping) members = ([]);
  int length;
  // An overriding member comes before the one it hides.
  foreach (_describe_program(p), array entry) {
    string name = entry[1];
    // Functions the compiler makes, for lambdas and initialisers.
    if (!stringp(name) || has_prefix(name, "__lambda") || members[name]) continue;
    string type = sprintf("%O", entry[2]);
    length += sizeof(name) + sizeof(type);
    if (sizeof(members) >= MEMBERS_MAX || length > MEMBERS_LENGTH_MAX)
      return ([ "members": map(sort(indices(members)), members), "truncated": Val.true ]);
    members[name] = ([
      "name": name,
      "type": type,
      "isProtected": entry[0] & 1 ? Val.true : Val.false,
    ]);
  }
  return ([ "members": map(sort(indices(members)), members) ]);
}

//! Why the probe in the preprocessed `code` would not give the type of what
//! the document says, or 0. A macro around the expression may repeat the probe,
//! or show it as a string, which has no PROBE_END.
string objection_to_probe(string code) {
  int is_found;
  foreach ((code / PROBE_START)[1..], string rest) {
    array(string) parts = rest / PROBE_END;
    if (sizeof(parts) < 2) continue;
    is_found = 1;
    array(string) tokens = ({ ")" }); // For a string that does not end.
    catch { tokens = Parser.Pike.split(parts[0] + "\n"); };
    // The probe is a function too, and would get its own type.
    if (has_value(tokens, "this_function")) return "this_function is not typed.";
    int depth;
    foreach (tokens, string token) {
      if ((< "(", "{", "[", "({", "([", "(<" >)[token]) depth++;
      else if ((< ")", "}", "]", "})", "])", ">)" >)[token]) depth--;
      if (depth < 0) break;
    }
    // What a macro puts behind the probe would be evaluated.
    if (depth) return "The brackets of the expression do not balance.";
  }
  return !is_found && "The compiler did not reach the expression.";
}
