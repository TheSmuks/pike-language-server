int main() {
  mixed by_name = master()->resolv("Reg.registered");
  mixed ready = master()->resolv("Reg")["direct"];
  write("%d %d %d %d\n", by_name(), ready(), Reg.registered(), Reg.direct());
  return 0;
}
