class Plugin { int start() { return 1; } int halt() { return 2; } }
int main() {
  Plugin plugin = Plugin();
  if (has_index(plugin, "stop")) write("stopping\n"); else write("no stop\n");
  write("%d %d %O\n", plugin->start(), plugin->halt(), plugin["pause"]);
  return 0;
}
