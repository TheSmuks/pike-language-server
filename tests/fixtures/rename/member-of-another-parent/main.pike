import .Kinds;
int show(A a) { return a->fd + a->size() + a->id; }
int main() {
  A a = C();
  D d = D();
  .first f = .both();
  write("%d %d %d %d %d\n", a->fd, a->size(), show(C()), d->other, f->depth + f->first_id);
  return 0;
}
