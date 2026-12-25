int shared_total() { return 9; }
int local_total() { return 1; }
void create() { add_constant("shared_total", shared_total); add_constant("alias", local_total); }
