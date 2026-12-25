inherit "heir.pike";
int main() {
  One one = One();
  write("%d %d %d\n", one->val, one->twice(), one->own());
  write("%d %d\n", Two()->sum(), Three()->own());
  Over over = Over();
  write("%d %d\n", over->val, over->seen());
  return 0;
}
