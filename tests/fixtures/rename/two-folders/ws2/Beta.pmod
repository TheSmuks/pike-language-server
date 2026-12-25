//! Greets from the second folder.
string beta_greeting(string who) { return "beta greets " + who; }

class BetaBox {
  int beta_size = 1;
  int beta_grow(int by) { beta_size += by; return beta_size; }
}
