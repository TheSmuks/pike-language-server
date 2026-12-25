mixed identity(mixed x) { return x; }
int main() {
  mixed plugin = identity(((program)"plugin.pike")());
  write("%d\n", plugin->run());
  return 0;
}
