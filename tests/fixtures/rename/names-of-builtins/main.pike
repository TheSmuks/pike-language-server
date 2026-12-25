int limit = 4;
class Local { int n = 2; }
string reverse(string s) { return predef::reverse(s) + "!"; }
int main() { write("%s %d %d\n", reverse("ab"), limit, Local()->n); return 0; }
