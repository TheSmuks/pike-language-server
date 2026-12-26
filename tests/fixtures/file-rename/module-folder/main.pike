import Zoo;
inherit Zoo.Cat : cat_of_zoo;
int main() {
  write("%d %d %d\n", Zoo.open(), Zoo.cat()->lives(), Zoo.Cat()->food());
  write("%d %d %d\n", Cat()->lives(), Food.grams(), Zoo.Wild.Lion()->lives());
  write("%d %d\n", Wild.Lion()->lives(), cat_of_zoo::lives());
  return 0;
}
