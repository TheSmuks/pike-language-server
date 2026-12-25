int alpha = 1;
int beta = 2;
class Pair {
  int left = 10; int right = 20;
  int diff() { int alpha = 5; return right - left + alpha + beta; }
}
int mix(int gamma) { return alpha + beta + gamma; }
int main() {
  write("%d %d %d %d\n", alpha, beta, Pair()->diff(), mix(3));
  return 0;
}
