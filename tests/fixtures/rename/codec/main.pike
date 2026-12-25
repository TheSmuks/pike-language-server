class Stamp { int day = 0; }
class Codec {
  int asked;
  string nameof(mixed what) { asked++; return what == Stamp ? "Stamp" : UNDEFINED; }
  object objectof(string name) { return 0; }
  program programof(string name) { return name == "Stamp" ? Stamp : 0; }
  mixed encode_object(object o) { return o->day; }
  void decode_object(object o, mixed data) { o->day = data; }
}
int main() {
  Stamp s = Stamp();
  s->day = 12;
  Codec codec = Codec();
  string packed = encode_value(s, codec);
  Stamp back = decode_value(packed, codec);
  write("%d %d\n", back->day, codec->asked > 0);
  return 0;
}
