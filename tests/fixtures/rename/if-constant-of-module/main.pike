#if constant(Feat.fast_path)
string speed() { return "fast"; }
#else
string speed() { return "slow"; }
#endif

#if constant(Feat.answer)
int answer() { return Feat.answer; }
#else
int answer() { return -1; }
#endif

#ifdef TURBO
int turbo = 9;
#elif constant(Feat.level)
int turbo = Feat.level();
#else
int turbo = 0;
#endif

int main() {
  write("%s %d %d\n", speed(), answer(), turbo);
  return 0;
}
