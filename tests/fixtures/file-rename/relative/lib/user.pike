inherit .Part;
import .Near;
class Boxed { inherit .Near.Box; }
.Near.Box made = .Near.Box();
int all() { return p() + f() + Boxed()->k + made->k + .Near.f() + .Part()->p(); }
