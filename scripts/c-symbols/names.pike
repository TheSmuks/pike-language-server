//! What this Pike can name and that has no Pike source, as JSON.
//!
//! `names.pike roots` lists the top level modules, `names.pike efuns` describes
//! the global functions and `names.pike <module>` one module. A process each,
//! because a module can take the process down: DVB does without a card.
//!
//! Classes are described with _describe_program, so none is instantiated.

constant DEPTH_MAX = 3;

//! Classes by a key that tells them apart: a template declares many on one line.
mapping(string:mapping) classes = ([]);
//! From a path to the key of the class it names.
mapping(string:string) paths = ([]);
//! From the path of a class or object written in Pike to the C classes it inherits.
mapping(string:array(string)) inherits = ([]);
array(mapping) names = ({});

string defined_at(mixed value) {
  if (programp(value)) return Program.defined(value) || "";
  if (functionp(value)) return Function.defined(value) || "";
  return objectp(value) ? Program.defined(object_program(value)) || "" : "";
}

int is_pike_source(string place) {
  return has_value(place, ".pike") || has_value(place, ".pmod");
}

//! Pike gives the path that it was built from: `src/modules/Gmp/mpz_glue.c:2393`.
//! What was compiled from a string, or is a directory of modules, has none.
int is_c_source(string place) { return has_value(place, "src/") && !is_pike_source(place); }

string type_text(mixed value) { return sprintf("%O", _typeof(value)); }

string key_of(program class_program) {
  return sprintf("%O %s", class_program, defined_at(class_program));
}

//! The nearest classes written in C that a class inherits.
array(string) c_ancestors(program class_program, int depth) {
  array(string) found = ({});
  if (depth > 8) return found;
  array(program) parents = ({});
  // Pike gives a function for some nested classes of Crypto and then refuses it.
  mixed problem = catch { parents = Program.inherit_list(class_program); };
  if (problem) werror("%O: %s", class_program, describe_error(problem));
  foreach (parents, program parent) {
    if (!is_c_source(defined_at(parent))) found += c_ancestors(parent, depth + 1);
    else {
      describe_class(parent);
      found += ({ key_of(parent) });
    }
  }
  return Array.uniq(found);
}

void describe_class(program class_program) {
  string key = key_of(class_program);
  if (classes[key]) return;
  classes[key] = ([ "defined": defined_at(class_program) ]);
  array(array(string)) members = ({});
  // Of a member: flags, name, type, kind, offset, inherit, and how deep that is.
  foreach (_describe_program(class_program), array member)
    if (!member[6] && stringp(member[1])) members += ({ ({ member[1], sprintf("%O", member[2]) }) });
  classes[key]->members = members;
  classes[key]->inherits = c_ancestors(class_program, 0);
}

//! What a holder has. A class does not say what is in it, and is not to be
//! instantiated for that.
array names_in(mixed holder) {
  // A directory of modules lists its own module.pmod as `module`.
  return (programp(holder) ? column(_describe_program(holder), 1) : indices(holder)) - ({ "module" });
}

void visit_members(string path, mixed holder, int depth) {
  array members = ({});
  mixed problem = catch { members = Array.uniq(sort(filter(names_in(holder), stringp))); };
  if (problem) werror("%s: %s", path, describe_error(problem));
  mapping(string:mixed) values = ([]);
  mapping(program:int) instances = ([]);
  foreach (members, string name) {
    problem = catch { values[name] = holder[name]; };
    // A class refuses every member that is not a class or a constant.
    if (problem && !programp(holder)) werror("%s.%s: %s", path, name, describe_error(problem));
    if (objectp(values[name])) instances[object_program(values[name])]++;
  }
  foreach (members, string name) {
    mixed value = values[name];
    // The 460 colours of Image.Color are values. A module has a program of its own.
    if (objectp(value) && instances[object_program(value)] > 1) continue;
    visit(path + "." + name, value, depth + 1, holder);
  }
}

void visit_program(string path, program value, int depth) {
  if (!is_c_source(defined_at(value))) {
    array(string) ancestors = c_ancestors(value, 0);
    if (sizeof(ancestors)) inherits[path] = ancestors;
  } else {
    describe_class(value);
    paths[path] = key_of(value);
  }
  visit_members(path, value, depth);
}

void visit_object(string path, object value, int depth) {
  program class_program = object_program(value);
  string place = defined_at(value);
  if (!class_program) return;
  if (!is_c_source(place)) {
    array(string) ancestors = c_ancestors(class_program, 0);
    if (sizeof(ancestors)) inherits[path] = ancestors;
  } else names += ({ ([ "path": path, "kind": "module", "type": type_text(value), "defined": place ]) });
  visit_members(path, value, depth);
}

void visit(string path, mixed value, int depth, mixed holder) {
  if (depth > DEPTH_MAX) return;
  if (programp(value)) visit_program(path, value, depth);
  // The other members of a class come with the class.
  else if (programp(holder)) return;
  else if (objectp(value)) visit_object(path, value, depth);
  else if (is_c_source(defined_at(functionp(value) ? value : holder))) names += ({ describe_name(path, value) });
}

//! `werror` is the `write` of an object, which is the name the source has.
mapping describe_name(string path, mixed value) {
  return ([
    "path": path,
    "kind": functionp(value) ? "function" : "constant",
    "type": type_text(value),
    "defined": defined_at(value),
    "declared": functionp(value) && function_name(value) || (path / ".")[-1],
  ]);
}

void visit_efuns() {
  foreach (sort(indices(all_constants())), string name) {
    mixed value = all_constants()[name];
    if (is_pike_source(defined_at(value))) continue;
    if (functionp(value)) names += ({ describe_name(name, value) });
    else if (programp(value)) visit_program(name, value, 0);
  }
}

int main(int argc, array(string) argv) {
  if (argv[1] == "roots") {
    write("%s", sort(indices(master()->root_module)) * "\n");
    return 0;
  }
  if (argv[1] == "efuns") visit_efuns();
  else visit(argv[1], master()->resolv(argv[1]), 0, 0);
  write("%s", Standards.JSON.encode(([ "classes": classes, "paths": paths, "inherits": inherits, "names": names ]), Standards.JSON.ASCII_ONLY));
  // Without the destructors: a module of a library that is half there can hang in them.
  _exit(0);
}
