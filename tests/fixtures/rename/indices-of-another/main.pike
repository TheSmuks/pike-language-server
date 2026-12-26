int main() {
  object thing = ((program)"lib.pike")();
  foreach (glob("tag_*", sort(indices(thing))), string name) write("%s %d\n", name, thing[name]());
  write("%d\n", thing->cost);
  return 0;
}
