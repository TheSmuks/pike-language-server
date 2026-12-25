class Box {
	int width = 2;
	int twice() {	return width	* 2; }
}
int main() {
	Box b = Box();
	write("%d %d\n", b->width, b
		->twice());
	return 0;
}
