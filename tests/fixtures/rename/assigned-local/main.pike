class Holder {
  object worker;
  int go() { worker = ((program)"worker.pike")(); return worker->speed(4) + worker->idle; }
}
int main() { write("%d\n", Holder()->go()); return 0; }
