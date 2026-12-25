class Item {
  int weight = 2;
  int cost() { return 7; }
  int rank() { return 1; }
}
int main() {
  array(Item) items = ({ Item(), Item() });
  Item one = items[0];
  write("%d %d %d %d %d\n", `+(@map(items, "cost")), has_index(one, "rank"), `+(@items->weight),
        sizeof(filter(items, "rank")), `->(one, "weight"));
  return 0;
}
