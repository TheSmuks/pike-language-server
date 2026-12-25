class Coin(int worth) {
  string encode_json() { return "\"coin\""; }
  int twice() { return worth * 2; }
}
int main() {
  Coin c = Coin(5);
  write("%s %d\n", Standards.JSON.encode(c), c->twice());
  return 0;
}
