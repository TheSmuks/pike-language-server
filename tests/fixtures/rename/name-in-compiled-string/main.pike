int main() {
  program made = compile_string("inherit \"lib.pike\"; int g() { return helper() + 1; }", "gen.pike");
  write("%d %d\n", made()->g(), ((program)"lib.pike")()->other());
  return 0;
}
