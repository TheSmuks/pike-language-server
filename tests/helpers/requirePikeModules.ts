// The Pike modules of pike.json come from `pmp install`, and git ignores them.
// Without Introspect the server cannot read modules written in C: hover and
// definition answer nothing there, and five tests failed in every fresh
// worktree with nothing that said why. So the run stops and names the command.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pikeAvailable } from "./pikeAvailable";

/** What to do before the tests can run in `root`, or null when nothing is missing. */
export function missingPikeModules(root: string, hasPike: boolean): string | null {
  // Tests that need Pike are skipped without it.
  if (!hasPike || existsSync(join(root, "modules", "Introspect.pmod"))) return null;
  return "Pike is installed, but modules/Introspect.pmod is not. Run `pmp install` in the checkout (pmp 0.6.0 or newer, https://github.com/TheSmuks/pmp).";
}

const missing = missingPikeModules(join(import.meta.dir, "../.."), pikeAvailable);
if (missing) throw new Error(missing);
