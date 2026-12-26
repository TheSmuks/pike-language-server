mixed pick(object thing, string key) { return thing[key]; }
mixed deep(string key, object thing) { return pick(thing, key); }
int main() {
  object item = ((program)"make.pike")()->item();
  write("%d %d\n", pick(item, "cost"), deep("price", item)());
  return 0;
}
