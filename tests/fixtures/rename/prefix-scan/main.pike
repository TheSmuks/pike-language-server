class Tags {
  mapping(string:function) found = ([]);
  string plain() { return "p"; }
  void create() {
    foreach (sort(indices(this)), string name)
      if (has_prefix(name, "tag_")) found[name[4..]] = this[name];
  }
}
class Mine {
  inherit Tags;
  string tag_hello() { return "hello"; }
  string tag_bye() { return "bye"; }
}
class Apart { string tag_none() { return "none"; } }
int main() {
  Mine m = Mine();
  write("%s %s %s %s\n", sort(indices(m->found)) * ",", m->found->hello(), m->plain(), Apart()->tag_none());
  return 0;
}
