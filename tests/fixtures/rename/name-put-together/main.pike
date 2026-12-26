class Thing {
  int get_cost() { return 3; }
  int get_size() { return 4; }
  int cost_max = 5;
  int plain = 6;
}
int main() {
  Thing thing = Thing();
  foreach (({ "cost", "size" }), string key) write("%d ", thing["get_" + key]());
  string what = "cost";
  write("%d ", thing[what + "_max"]);
  write("%d ", thing[sprintf("get_%s", what)]());
  write("%d\n", thing->plain);
  return 0;
}
