int main() { object d = ((program)"defs.pike")(); write("%d %d\n", ((program)"user.pike")()->ask(), d->local_total()); return 0; }
