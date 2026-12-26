// worker.pike — Long-lived Pike subprocess for the LSP server.
//
// Reads JSON requests from stdin (one per line), dispatches to handlers,
// writes JSON responses to stdout (one per line).
//
//   Request:  {"id": 1, "method": "diagnose", "params": {...}}
//   Response: {"id": 1, "result": {...}}
//   Error:    {"id": 1, "error": {"code": -1, "message": "..."}}
//
//   diagnose  — Compile a file and return diagnostics
//   typeAt    — Type of the expression marked in a source, and its members
//   signature — Get function/method signature
//   ping      — Health check
//   autodoc   — Extract AutoDoc XML from Pike source
//   resolve   — Resolve a symbol to its kind, source location, and inheritance chain

// Import Common module for shared utilities
import Common;

// Create handler on demand for backwards compatibility
object make_handler() {
  return Common()->DiagnosticHandler();
}

// ---------------------------------------------------------------------------
// Dependency freshness
//
// The worker is a long-lived process and Pike's master caches every module it
// resolves — programs[] (compiled programs), fc[] (resolved module values),
// and the per-directory dirnode caches. Without eviction an importer keeps
// compiling against the first version of a workspace module the master ever
// saw, no matter what is on disk or in the editor by now.
// ---------------------------------------------------------------------------

//! Evict every master cache layer that can pin a stale version of `path`.
void invalidate_module_caches(string path) {
  object m = master();
  mixed prog = m->programs[path];
  if (programp(prog)) catch { m->unregister(prog); };
  m_delete(m->programs, path);
  m_delete(m->fc, path);
}

//! Rebuild the directory node listing `dir`, so a module created or deleted
//! since the last diagnose is seen.
//!
//! Once per directory per diagnose, never once per dependency: rebuilding a
//! module-path entry re-reads the whole directory, so repeating it for each
//! dependency costs (dependencies x directory entries) per diagnose. On a
//! workspace root holding a few thousand files that is the difference between
//! a millisecond and a tenth of a second on every keystroke.
void refresh_module_directory(string dir) {
  object m = master();
  object dn = m->fc[dir];
  if (objectp(dn) && dn->is_resolv_dirnode)
    catch { dn->cache = ([]); };
  if (!has_value(m->pike_module_path, dir)) return;
  catch {
    m->remove_module_path(dir);
    m_delete(m->fc, dir);
    m->add_module_path(dir);
  };
}

//! List the module folders of the workspace again, and the folders in them. The
//! master lists each once, so a module that came since is "undefined", and the
//! old name of a renamed one still found.
void forget_module_folders(array(string) module_paths) {
  object m = master();
  // Pike's own modules do not change, and there are many.
  module_paths -= m->system_module_path;
  array(string) below = map(module_paths, lambda(string path) { return combine_path(path, ""); });
  foreach (indices(m->fc), string path) {
    if (!Array.any(below, lambda(string folder) { return has_prefix(path + "/", folder); })) continue;
    mixed node = m->fc[path];
    // A module may have a `->` of its own that throws.
    catch { if (objectp(node) && object_program(node) == m->dirnode) m_delete(m->fc, path); };
  }
  foreach (module_paths, string path) m->remove_module_path(path);
}

//! The files that came or went, as the server counts them.
int folders_version;

//! Whether `dep` carries a usable dependency path.
int(0..1) is_dependency(mixed dep) {
  return mappingp(dep) && stringp(dep["file"]) && sizeof(dep["file"]);
}

//! Refresh every workspace dependency of one diagnose.
//!
//! Directories first, then the per-file evictions and overlays leaf-first: an
//! overlay compiles at registration time, so its own imports must already be
//! fresh, and a directory rebuild must not run between two overlays.
void refresh_dependencies(array deps) {
  array(string) dirs = ({});
  foreach(deps, mixed dep) {
    if (!is_dependency(dep)) continue;
    string dir = dirname(dep["file"]);
    if (!has_value(dirs, dir)) dirs += ({ dir });
  }
  foreach(dirs, string dir) refresh_module_directory(dir);

  foreach(deps, mixed dep) {
    if (!is_dependency(dep)) continue;
    invalidate_module_caches(dep["file"]);
    if (stringp(dep["source"]))
      register_dependency_overlay(dep["file"], dep["source"]);
    refreshed[dep["file"]] = ({ dep["source"], ++refresh_count });
  }
}

//! What each dependency was refreshed with last: its open text, or 0 for the
//! file on disk, and the number of that refresh. The process restarts after
//! so many requests, which bounds it.
mapping(string:array) refreshed = ([]);
int refresh_count;

//! The state of the files on disk, as the server counts it, for `refreshed`.
int files_version;

//! Refresh from the first dependency on that is not what it was. All that
//! follow may use it, as the list is leaf-first. So may one that was refreshed
//! before a dependency in front of it, for another document.
void refresh_changed_dependencies(array deps) {
  int newest;
  foreach (deps; int at; mixed dep) {
    if (!is_dependency(dep)) continue;
    array last = refreshed[dep["file"]];
    if (!last || last[0] != dep["source"] || last[1] < newest) {
      refresh_dependencies(deps[at..]);
      return;
    }
    newest = last[1];
  }
}

//! Register the live editor buffer of a dependency: the master consults
//! programs[] before reading disk, so a compile of the importer then sees
//! unsaved content. Compile errors here belong to the dependency's own
//! diagnose run, so the handler is a throwaway; on failure the on-disk
//! version stays authoritative.
void register_dependency_overlay(string path, string source) {
  object handler = make_handler();
  program prog;
  catch { prog = compile_string(source, path, handler); };
  if (programp(prog)) master()->programs[path] = prog;
}

//! Whether this is the master's own class for a directory module, whose members
//! are not the module's.
int(0..1) is_directory_module(program p) {
  object m = master();
  return p == m->dirnode || p == m->joinnode;
}

// ---------------------------------------------------------------------------
// Method: diagnose
// ---------------------------------------------------------------------------

//! Give the compiler what the document has: its module, include and program
//! paths, and the workspace files it uses as they are now.
//!
//! Without `files_version` nothing says whether the files on disk changed, so
//! every dependency is refreshed.
void prepare_environment(mapping params) {
  if (params["module_paths"] && params["folders_version"] != folders_version) {
    forget_module_folders(params["module_paths"]);
    folders_version = params["folders_version"];
  }
  // Add module paths if provided. Reversed so the first listed path ends up
  // frontmost in the search order, matching `pike -M` semantics.
  if (params["module_paths"]) {
    foreach(reverse(params["module_paths"]), string mp) {
      add_module_path(mp);
    }
  }
  if (params["include_paths"]) {
    foreach(reverse(params["include_paths"]), string ip) {
      add_include_path(ip);
    }
  }
  if (params["program_paths"]) {
    foreach(reverse(params["program_paths"]), string pp) {
      add_program_path(pp);
    }
  }

  if (!params["files_version"] || params["files_version"] != files_version)
    refreshed = ([]);
  files_version = params["files_version"];
  if (arrayp(params["dependencies"]))
    refresh_changed_dependencies(params["dependencies"]);
}

//! Let the master load again what it could not load before. It remembers a
//! program that did not compile as 0, and then no longer says why.
void forget_failed_programs() {
  mapping programs = master()->programs;
  foreach (indices(programs), string path)
    if (!programs[path]) m_delete(programs, path);
}

//! The text to compile: the one in the request, or the bytes on disk where the
//! request asks for those. An editor's text is what was decoded from them, and
//! hides what Pike rejects in them, such as a byte order mark.
string source_to_diagnose(mapping params) {
  if (!params["from_disk"]) return params["source"] || "";
  string source = Stdio.read_file(params["file"]);
  if (!source) error("Cannot read %s: %s.\n", params["file"], strerror(errno()));
  return source;
}

constant STRICT_TYPES = "#pragma strict_types";

//! Whether the preprocessed text of a file has the pragma itself. One in a
//! header holds only for what follows the #include, so it is not counted.
int(0..1) declares_strict_types(string code) {
  // cpp() names the file at the start, and again on each way in and out of a header.
  array(string) sections = ("\n" + code) / "\n#line ";
  string own_file;
  if (sizeof(sections) < 2 || sscanf(sections[1], "%*d %s\n", own_file) != 2) return 0;
  foreach (sections[1..], string section) {
    array(string) lines = section / "\n";
    if (!has_suffix(lines[0], " " + own_file)) continue;
    // The lexer reads the word up to a space.
    foreach (lines[1..], string line)
      if (has_prefix(line + " ", STRICT_TYPES + " ")) return 1;
  }
  return 0;
}

//! `messages` without those that are in `known`, each of which counts once.
array(mapping) without_known(array(mapping) messages, array(mapping) known) {
  mapping(string:int) counts = ([]);
  foreach (known, mapping message) counts[encode_value_canonic(message)]++;
  return filter(messages, lambda(mapping message) { return --counts[encode_value_canonic(message)] < 0; });
}

//! Messages of the preview in one answer, and bytes of them. One file of Pike's
//! own library has 11000. The server takes an answer of 1 MB, and the hints of
//! one file that it publishes are 1000 at most.
constant PREVIEW_MAX = 900;
//! Bytes of the messages of one compile, and the same of the preview.
constant MESSAGES_BYTES_MAX = 400000;

//! The first of `messages` that fit an answer.
array(mapping) fitting(array(mapping) messages) {
  int bytes;
  foreach (messages; int index; mapping message) {
    bytes += sizeof(Standards.JSON.encode(as_utf8(message)));
    if (bytes > MESSAGES_BYTES_MAX) return messages[..index - 1];
  }
  return messages;
}

//! The same for a compile. An error is never left out for a warning.
array(mapping) fitting_errors_first(array(mapping) messages) {
  if (sizeof(fitting(messages)) == sizeof(messages)) return messages;
  array(int) is_error = map(messages, lambda(mapping message) { return message["severity"] == "error"; });
  return fitting(filter(messages, is_error) + filter(messages, map(is_error, `!)));
}

//! The first of `messages` that fit an answer, and how many do not.
mapping fit_preview(array(mapping) messages) {
  array(mapping) shown = fitting(messages[..PREVIEW_MAX - 1]);
  return ([ "state": "compiled", "diagnostics": shown, "omitted": sizeof(messages) - sizeof(shown) ]);
}

//! What Pike would say more if the file began with `#pragma strict_types`
//! (decision 0061). `plain` is what it says without. The pragma goes in front
//! of the preprocessed text, which begins with a #line of its own: so no line
//! moves, and a `#charset` or `#pike` in front is read as before.
mapping strict_types_preview(string code, string filepath, array(mapping) plain) {
  if (declares_strict_types(code)) return ([ "state": "declared", "diagnostics": ({}), "omitted": 0 ]);
  // The first compile has said what is wrong with these. So must this one, or
  // the same message would look like another.
  forget_failed_programs();
  object handler = make_handler();
  // The handler has the messages; the exception only says that there are some.
  catch { program compiled = compile(STRICT_TYPES + "\n" + code, handler); };
  array(mapping) strict = Common()->normalize_diagnostics(handler->errors, handler->warnings, filepath);
  return fit_preview(without_known(strict, plain));
}

mapping handle_diagnose(mapping params) {
  string source = source_to_diagnose(params);
  string filepath = params["file"] || "<buffer>";
  int started = gethrtime();

  prepare_environment(params);
  forget_failed_programs();

  object handler = make_handler();
  string code;
  // What compile_string() does, keeping the preprocessed text. The result is
  // used because the compiler drops a compile() whose result is not.
  program compiled_prog;
  mixed compile_err = catch {
    code = cpp(source, filepath, 1, handler);
    if (code) compiled_prog = compile(code, handler);
  };

  array diagnostics = Common()->normalize_diagnostics(handler->errors, handler->warnings, filepath);
  array(mapping) shown = fitting_errors_first(diagnostics);
  mapping result = ([
    "diagnostics": shown,
    "exit_code": compile_err ? 1 : 0,
    // The compiler reports 21 errors and drops the rest.
    "truncated": sizeof(handler->errors) > 20 || sizeof(shown) < sizeof(diagnostics) ? Val.true : Val.false,
    // Without an error either, the file told Pike not to compile it.
    "has_program": compiled_prog ? Val.true : Val.false,
  ]);

  // The second compile takes about as long as the first. It must not use up
  // the time the server waits, which would lose the first one's messages too.
  int start_ms_max = params["strict_types_start_ms_max"];
  if (start_ms_max) {
    int is_late = gethrtime() - started > start_ms_max * 1000;
    if (is_late) result["strict_types"] = ([ "state": "skipped", "diagnostics": ({}), "omitted": 0 ]);
    // Without a text, the preprocessor has already said all there is.
    else result["strict_types"] = code ? strict_types_preview(code, filepath, diagnostics)
      : fit_preview(({}));
  }
  return result;
}

// ---------------------------------------------------------------------------
// Method: ping
// ---------------------------------------------------------------------------

mapping handle_ping(mapping params) {
  return ([ "status": "ok", "pike_version": Common()->get_pike_version() ]);
}

// ---------------------------------------------------------------------------
// Method: typeAt
//
// The server has put a call of TYPE_PROBE, with typeof() of the expression as
// its argument, where the expression stands (decision 0051). It is the
// condition of a _Static_assert, so the compiler calls it while compiling, and
// hands over the type value. The expression itself is typed and not run.
// ---------------------------------------------------------------------------

//! Arrays of arrays looked into for the members `->` maps over.
constant ELEMENT_DEPTH_MAX = 8;

//! What `value[0]` is for an array of this type, or 0.
mixed element_type(mixed type) {
  if (!has_prefix(sprintf("%O", type), "array")) return 0;
  mixed indexing = __low_check_call(typeof(`[]), type);
  mixed indexed = indexing && __low_check_call(indexing, typeof(0));
  return indexed && __get_return_type(indexed);
}

//! The program whose members `->` reaches on a value of this type, or 0.
program program_of_type(mixed type) {
  for (int depth = 0; type && depth < ELEMENT_DEPTH_MAX; depth++) {
    program p;
    // The cast throws for a type that is no object: that is the answer.
    catch { p = (program)type; };
    if (p) return is_directory_module(p) ? 0 : p;
    type = element_type(type);
  }
  return 0;
}

mapping handle_type_at(mapping params) {
  prepare_environment(params);

  object common = Common();
  int is_probed;
  mixed type;
  add_constant(common->TYPE_PROBE, lambda(mixed given) {
    if (!is_probed) type = given;
    is_probed = 1;
    return 1;
  });
  object handler = make_handler();
  string objection;
  // What compile_string() does, with a look at the text in between. The result
  // is used because the compiler drops a compile() whose result is not.
  program compiled;
  mixed err = catch {
    string code = cpp(params["source"], params["file"], 1, handler);
    objection = code && common->objection_to_probe(code);
    if (code && !objection) compiled = compile(code, handler);
  };
  add_constant(common->TYPE_PROBE);

  // Other errors do not matter: the probe stands where the expression did, and
  // causes some itself.
  if (is_probed) {
    program p = program_of_type(type);
    return ([ "type": sprintf("%O", type) ]) + (p ? common->members_of_program(p) : ([]));
  }
  if (objection || !sizeof(handler->errors))
    return ([ "failure": objection || (err ? describe_error(err) : "The compiler did not reach the expression."), "line": 0 ]);
  mapping first = handler->errors[0];
  return ([ "failure": first["message"], "line": first["line"] ]);
}

// ---------------------------------------------------------------------------
// Method: resolve
// ---------------------------------------------------------------------------

//! The program of an object, or 0.
program program_of_object(mixed value) {
  if (!objectp(value)) return 0;
  program p = object_program(value);
  return is_directory_module(p) ? 0 : p;
}

mapping handle_resolve(mapping params) {
  string symbol = params["symbol"] || "";
  if (!sizeof(symbol))
    return ([ "resolved": Val.false, "error": "Missing symbol name" ]);

  mixed err = catch {
    // Resolve Introspect at RUNTIME, not compile time.
    // Pike's `import` is a compile-time directive — it fails the entire
    // script if the module is absent. master()->resolv() defers to runtime.
    //
    // Resolve the submodules by their full dotted path. Indexing the parent
    // module object at runtime (`introspect->Discover`) returns 0 because Pike
    // does not auto-load submodule dirnodes through `->`; only the compile-time
    // `.` operator or a fully-qualified resolv() triggers the load.
    object discover = master()->resolv("Introspect.Discover");
    object describe = master()->resolv("Introspect.Describe");
    if (!discover) {
      return ([ "resolved": Val.false, "error": "Introspect module not available" ]);
    }

    mapping info = discover->resolve_symbol(symbol);
    if (!info)
      return ([ "resolved": Val.false, "symbol": symbol ]);

    // Strip program object — not JSON-serializable
    m_delete(info, "program");

    // Members and inheritance, of a class or of what an object is made from:
    // Crypto.SHA1 and ADT.Table.ASCII are objects.
    if (describe) {
      program p = info["kind"] == "class"
        ? discover->resolve_program(symbol)
        : program_of_object(master()->resolv(symbol));
      if (p) {
        mapping desc = describe->describe_program(p);
        if (desc["methods"])
          info["methods"] = desc["methods"];
        if (desc["constants"])
          info["constants"] = desc["constants"];
        if (sizeof(desc["inherits"] || ({})))
          info["inherits"] = desc["inherits"];
        if (sizeof(desc["inherited_methods"] || ({})))
          info["inherited_methods"] = desc["inherited_methods"];
        if (sizeof(desc["inherited_constants"] || ({})))
          info["inherited_constants"] = desc["inherited_constants"];
      }
    }

    return ([ "resolved": Val.true ]) + info;
  };

  if (err)
    return ([ "resolved": Val.false, "error": sprintf("resolve failed: %O", err) ]);
}


// ---------------------------------------------------------------------------
// Method: autodoc
// ---------------------------------------------------------------------------

mapping handle_autodoc(mapping params) {
  string source = params["source"] || "";
  string filepath = params["file"] || "<autodoc>";

  mixed err = catch {
    object ns = Tools.AutoDoc.PikeExtractor.extractNamespace(
      source, filepath, "predef", Tools.AutoDoc.FLAG_KEEP_GOING);
    if (ns) {
      return ([ "xml": ns->xml() ]);
    }
    return ([ "xml": "" ]);
  };

  return ([ "xml": "", "error": sprintf("autodoc failed: %O", err) ]);
}

// ---------------------------------------------------------------------------
// Heartbeat watchdog (US3, ADR 0032)
// ---------------------------------------------------------------------------

// Last heartbeat timestamp from the LSP server. Updated on each heartbeat
// notification. When the watchdog thread detects no heartbeat within the
// timeout window, the worker exits cleanly to prevent orphan processes.
int last_heartbeat_time = time();

// Watchdog timeout in seconds. 0 = disabled (backward compat).
// Set via PIKE_LSP_WATCHDOG_TIMEOUT_SECS environment variable.
int watchdog_timeout_secs = 0;

// Check interval for the watchdog thread.
constant WATCHDOG_CHECK_INTERVAL_SECS = 10;

/**
 * Watchdog thread: periodically checks whether a heartbeat has been received
 * within the timeout window. If not, exits cleanly.
 *
 * This prevents orphan Pike processes on shared SSH dev servers when the
 * LSP server crashes, is force-killed, or hibernates. The server sends
 * periodic heartbeat notifications; if they stop, the worker self-terminates.
 */
void heartbeat_watchdog_thread(int timeout_secs) {
  while (1) {
    sleep(WATCHDOG_CHECK_INTERVAL_SECS);
    int elapsed = time() - last_heartbeat_time;
    if (elapsed > timeout_secs) {
      werror("[worker] Heartbeat watchdog: no heartbeat for %d seconds, exiting.\n", elapsed);
      exit(0);
    }
  }
}

/**
 * Handle a heartbeat notification from the LSP server.
 * Updates the last heartbeat timestamp. Returns 0 (no response) because
 * heartbeat is a fire-and-forget notification, not a request.
 */
mapping handle_heartbeat() {
  last_heartbeat_time = time();
  return 0;
}

// ---------------------------------------------------------------------------
// Main loop: read requests from stdin, dispatch, write responses
// ---------------------------------------------------------------------------

//! The value with every string in it as UTF-8.
//!
//! The source arrives as UTF-8 bytes, so a message that quotes it is UTF-8
//! already. After a @expr{#charset@} line Pike reads characters instead, and a
//! message quotes those: they need encoding, and a wide string cannot be written.
//! Decided for each string, because a message can also quote a single byte.
mixed as_utf8(mixed value) {
  if (stringp(value)) return catch(utf8_to_string(value)) ? string_to_utf8(value) : value;
  if (arrayp(value)) return map(value, as_utf8);
  if (mappingp(value)) return mkmapping(indices(value), map(values(value), as_utf8));
  return value;
}

void send_response(mapping response) {
  Stdio.stdout->write("%s\n", Standards.JSON.encode(as_utf8(response)));
}

int main() {
  // Signal readiness
  Stdio.FILE stdin = Stdio.stdin;

  // Start the heartbeat watchdog thread if a timeout is configured.
  // The LSP server sets PIKE_LSP_WATCHDOG_TIMEOUT_SECS when it enables
  // heartbeat scheduling. Without the env var, no watchdog runs (backward
  // compat for older servers that never send heartbeats).
  string timeout_env = getenv("PIKE_LSP_WATCHDOG_TIMEOUT_SECS") || "0";
  watchdog_timeout_secs = (int)timeout_env;
  if (watchdog_timeout_secs > 0) {
    Thread.Thread(heartbeat_watchdog_thread, watchdog_timeout_secs);
  }

  string line;
  while ((line = stdin->gets())) {
    if (!sizeof(String.trim_all_whites(line))) continue;

    mixed parsed = catch {
      mapping request = Standards.JSON.decode(line);

      int id = request["id"];
      string method = request["method"];
      mapping params = request["params"] || ([]);

      mapping response;

      if (method == "diagnose") {
        mapping result = handle_diagnose(params);
        response = ([ "id": id, "result": result ]);
      } else if (method == "ping") {
        mapping result = handle_ping(params);
        response = ([ "id": id, "result": result ]);
      } else if (method == "typeAt") {
        mapping result = handle_type_at(params);
        response = ([ "id": id, "result": result ]);
      } else if (method == "autodoc") {
        mapping result = handle_autodoc(params);
        response = ([ "id": id, "result": result ]);
      } else if (method == "resolve") {
        mapping result = handle_resolve(params);
        response = ([ "id": id, "result": result ]);
      } else if (method == "heartbeat") {
        // Heartbeat is a fire-and-forget notification — no response.
        handle_heartbeat();
        continue;
      } else {
        response = ([
          "id": id,
          "error": ([ "code": -1, "message": "Unknown method: " + method ]),
        ]);
      }

      send_response(response);
    };

    if (parsed) {
      // Parse error — try to send an error response
      catch {
        // Best effort: try to extract id from the raw line
        int error_id = 0;
        sscanf(line, "%*s\"id\":%d", error_id);
        send_response(([
          "id": error_id,
          "error": ([ "code": -1, "message": sprintf("Parse error: %O", parsed) ]),
        ]));
      };
    }
  }

  return 0;
}
