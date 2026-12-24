//! DiagnosticsTests.pike — Unit tests for normalize_diagnostics function
//!
//! The messages are Pike's own: each test compiles a program that provokes the
//! one it is about. An invented message tests the inventor's memory (#276).

import PUnit;
import PUnit.TestRunner;

// Import Common module
import Common;

inherit PUnit.TestCase;

// Access Common module object
object get_common() { return Common(); }

//! What Pike raises for a program, as the server's worker collects it.
object compile_messages(string source) {
  object handler = get_common()->DiagnosticHandler();
  catch { compile_string(source, "test.pike", handler); };
  return handler;
}

//! The normalized diagnostics of a program.
array normalized(string source) {
  object handler = compile_messages(source);
  return get_common()->normalize_diagnostics(handler->errors, handler->warnings);
}

void test_normalize_empty_input() {
  assert_equal(0, sizeof(normalized("int main() { return 0; }")));
}

void test_normalize_error_only() {
  array result = normalized("\n\nint main() { return foo; }");
  assert_equal(1, sizeof(result));
  assert_equal("error", result[0]["severity"]);
  assert_equal(3, result[0]["line"]);
  assert_equal("undefined_identifier", result[0]["category"]);
}

void test_normalize_warning_only() {
  array result = normalized("int main() { int x; return 0; }");
  assert_equal(1, sizeof(result));
  assert_equal("warning", result[0]["severity"]);
  assert_equal("unused_variable", result[0]["category"]);
}

void test_normalize_mixed_errors_and_warnings() {
  // The error is on the later line, and handed over first.
  array result = normalized("static int x;\nint y = foo;");
  assert_equal(({ 1, 2 }), result->line);
  assert_equal(({ "warning", "error" }), result->severity);
}

void test_normalize_continuation_lines() {
  // Pike raises three messages; the types belong to the first.
  string source = "int x = \"a\";";
  assert_equal(3, sizeof(compile_messages(source)->errors));
  array result = normalized(source);
  assert_equal(1, sizeof(result));
  // The dots that end Pike's lines are gone.
  assert_equal("int", result[0]["expected_type"]);
  assert_equal("string(97..97)", result[0]["actual_type"]);
}

void test_normalize_keeps_the_signature_of_a_call() {
  array result = normalized("int foo(int a) { return a; }\nint x = foo();");
  assert_equal(1, sizeof(result));
  assert_equal("int", result[0]["expected_type"]);
  assert_equal("function(int : int)", result[0]["actual_type"]);
}

void test_normalize_type_mismatch_category() {
  assert_equal("type_mismatch", normalized("int x = \"a\";")[0]["category"]);
}

void test_normalize_wrong_return_type_category() {
  assert_equal("wrong_return_type", normalized("int foo() { return \"a\"; }")[0]["category"]);
}

void test_normalize_undefined_identifier_category() {
  assert_equal("undefined_identifier", normalized("int main() { return x; }")[0]["category"]);
}

void test_normalize_wrong_arity_too_few() {
  assert_equal("wrong_arity", normalized("int foo(int a) { return a; }\nint x = foo();")[0]["category"]);
}

void test_normalize_wrong_arity_too_many() {
  assert_equal("wrong_arity", normalized("int foo() { return 1; }\nint x = foo(1);")[0]["category"]);
}

void test_normalize_syntax_error_category() {
  assert_equal("syntax_error", normalized("int main() { return 1 }")[0]["category"]);
}

void test_normalize_bad_argument_category() {
  assert_equal("bad_argument", normalized("int foo(int a, int b) { return a; }\nint x = foo(1, \"a\");")[0]["category"]);
}

void test_normalize_unused_variable_category() {
  assert_equal("unused_variable", normalized("int main() { int x; return 0; }")[0]["category"]);
}

void test_normalize_unknown_category() {
  assert_equal("unknown", normalized("static int x;")[0]["category"]);
}

void test_normalize_sorting_by_line_number() {
  // Pike warns about the variables of a function last one first.
  string source = "int f() {\n int a;\n int b;\n int c;\n return 0;\n}";
  assert_equal(({ 4, 3, 2 }), compile_messages(source)->warnings->line);
  assert_equal(({ 2, 3, 4 }), normalized(source)->line);
}

void test_normalize_multiple_on_same_line() {
  assert_equal(2, sizeof(normalized("int f() { return foo + bar; }")));
}
