int main() {
  array mixed_bag = ({ Goods.Bread(), Goods.Gold() });
  write("%s", (array(string))map(mixed_bag, "price") * ",");
  string by_name = "stock";
  write(" %d %d\n", mixed_bag[0][by_name], has_index(mixed_bag[1], "stock"));
  return 0;
}
