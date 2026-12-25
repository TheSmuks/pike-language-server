//! Greets from the first folder.
string alpha_greeting(string who) { return "alpha greets " + who; }

class AlphaBox {
  int alpha_size = 1;
  int alpha_grow(int by) { alpha_size += by; return alpha_size; }
}
