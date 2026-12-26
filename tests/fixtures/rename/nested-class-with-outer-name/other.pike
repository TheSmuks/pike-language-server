inherit "tables.pike";
class Row { int width = 2; }
class Sheet { inherit Table; int f() { Row r = Row(); return r->width; } }
class Grid { inherit Table; array(Row) rows = ({ Row(), Row() }); int f() { return `+(@rows->width); } }
int main() { write("%d %d %d\n", Sheet()->f(), Grid()->f(), Row()->width); return 0; }
