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

//! Normalize raw diagnostics with category classification
array normalize_diagnostics(array raw_errors, array raw_warnings,
                            string|void compiled_file) {
  array all = ({});

  foreach (raw_errors, mapping e) {
    mapping d = ([
      "line": e["line"],
      "severity": "error",
      "message": e["message"]
    ]);
    string origin = foreign_origin(e, compiled_file);
    if (origin) d["file"] = origin;
    all += ({ d });
  }

  foreach (raw_warnings, mapping w) {
    mapping d = ([
      "line": w["line"],
      "severity": "warning",
      "message": w["message"]
    ]);
    string origin = foreign_origin(w, compiled_file);
    if (origin) d["file"] = origin;
    all += ({ d });
  }

  sort(all->line, all);

  array result = ({});
  int j = 0;

  while (j < sizeof(all)) {
    mapping d = all[j];
    string msg = d["message"];

    if (has_prefix(msg, "Expected: ") && sizeof(result) > 0) {
      string expected = msg[10..];
      if (sizeof(expected) > 0 && expected[-1] == '.')
        expected = expected[..sizeof(expected)-2];
      result[-1]["expected_type"] = expected;
      j++;
      continue;
    }

    if (has_prefix(msg, "Got     : ") && sizeof(result) > 0) {
      string actual = msg[10..];
      if (sizeof(actual) > 0 && actual[-1] == '.')
        actual = actual[..sizeof(actual)-2];
      result[-1]["actual_type"] = actual;
      j++;
      continue;
    }

    string category = "unknown";
    if (has_value(msg, "Bad type in assignment"))
      category = "type_mismatch";
    else if (has_value(msg, "Wrong return type"))
      category = "wrong_return_type";
    else if (has_value(msg, "Undefined identifier"))
      category = "undefined_identifier";
    else if (has_value(msg, "Too few arguments"))
      category = "wrong_arity";
    else if (has_value(msg, "Too many arguments"))
      category = "wrong_arity";
    else if (has_value(msg, "syntax error"))
      category = "syntax_error";
    else if (has_value(msg, "Bad argument"))
      category = "bad_argument";
    else if (has_value(msg, "Unused local variable"))
      category = "unused_variable";

    d["category"] = category;

    int k = j + 1;
    while (k < sizeof(all) && all[k]["line"] == d["line"]) {
      string next_msg = all[k]["message"];
      if (has_prefix(next_msg, "Expected: ")) {
        string expected = next_msg[10..];
        if (sizeof(expected) > 0 && expected[-1] == '.')
          expected = expected[..sizeof(expected)-2];
        d["expected_type"] = expected;
        k++;
      } else if (has_prefix(next_msg, "Got     : ")) {
        string actual = next_msg[10..];
        if (sizeof(actual) > 0 && actual[-1] == '.')
          actual = actual[..sizeof(actual)-2];
        d["actual_type"] = actual;
        k++;
      } else if (has_value(next_msg, "Function type:")) {
        k++;
      } else {
        break;
      }
    }

    result += ({ d });
    j = k;
  }

  return result;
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
