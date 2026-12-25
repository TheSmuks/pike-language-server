void fail(array values) {
  write("%O\n", values[1]);
}
int main() {
  fail(({}));
  return 0;
}
