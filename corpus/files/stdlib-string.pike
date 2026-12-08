//! Test String module functions in Pike.
//! Valid file — all String operations are valid.

#pike 7.8
#pragma strict_types

// String.Buffer for efficient concatenation
void test_string_buffer() {
  String.Buffer buf = String.Buffer();
  buf->add("hello");
  buf->add(" ");
  buf->add("world");
  buf->putchar('!'); // add single character
  string result = (string)buf;
}

// String.trim_all_whites removes whitespace from both ends
void test_string_trim() {
  string s = " hello world ";
  string trimmed = String.trim_all_whites(s);
  string spaces_tabs = String.trim_whites(s); // spaces and tabs only
  string untouched = s;
}

// String.split and join
void test_string_split_join() {
  string s = "one,two,three";
  array(string) parts = s / ","; // split
  parts = s / ",";
  string joined = parts * ", "; // join
}

// String functions
void test_string_functions() {
  string upper = upper_case("hello"); // "HELLO"
  string lower = lower_case("WORLD"); // "world"
  int cmp = "a" < "b"; // strings compare lexically

  // String.capitalize
  string cap = String.capitalize("hello world");

  // String.replace
  string replaced = replace("hello world", "world", "pike");
}

// String.count
void test_string_count() {
  string s = "hello world";
  int count = String.count(s, "l"); // 3
  int count2 = String.count(s, "o"); // 2
}

// String.pad
void test_string_pad() {
  string s = "42";
  string left_padded = sprintf("%5s", s); // "   42"
}
