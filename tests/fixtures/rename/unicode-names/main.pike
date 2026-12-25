#charset utf-8
int größe = 3;
int é(int x) { return x + größe; }
int main() { string smile = "😀"; write("%d %d %d\n", /* 😀 */ größe, é(1), sizeof(smile)); return 0; }
