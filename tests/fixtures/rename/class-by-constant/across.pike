import .Shapes;
class Kid { inherit Round; int h() { return radius() + 1; } }
class Other { inherit .Shapes.Whole; int h() { return part() + 1; } }
int main() { write("%d %d\n", Kid()->h(), Other()->h()); return 0; }
