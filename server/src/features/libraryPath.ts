/**
 * The path a program of Pike's own library is known by: `Stdio.File`.
 *
 * Its source does not say everything about it. `Stdio.File` gets `seek` from C
 * code, and the bundled index and the running Pike, which know that, are asked
 * by path.
 */

import { join } from "node:path";
import { placeOf, programAround, type Entity } from "./nameBinding";
import type { ResolutionContext } from "./workspaceResolution";
import { uriToPath } from "../util/uri";

/** Classes nested in one another that a path is made for. */
const NESTING_MAX = 16;

/** The path of a class or file of Pike's library, or null for any other. */
export function libraryPathOf(ctx: ResolutionContext, entity: Entity): string | null {
  const classes: string[] = [];
  let program: Entity | null = entity;
  for (let depth = 0; program?.kind === "declaration" && depth < NESTING_MAX; depth++) {
    classes.unshift(program.decl.name);
    program = programAround(placeOf(program));
  }
  if (program?.kind !== "file") return null;
  const module = modulePathOf(ctx.resolver.pikeHome, uriToPath(program.uri));
  return module === null ? null : [module, ...classes].join(".");
}

/** `Calendar.Time` for lib/modules/Calendar.pmod/Time.pmod. */
function modulePathOf(pikeHome: string, file: string): string | null {
  if (pikeHome === "") return null;
  // Source builds have lib/modules, packages modules.
  for (const directory of [join(pikeHome, "lib", "modules"), join(pikeHome, "modules")]) {
    if (!file.startsWith(`${directory}/`)) continue;
    const names = file.slice(directory.length + 1).split("/").filter(name => name !== "" && name !== "module.pmod");
    return names.map(name => name.replace(/\.(pmod|pike)$/, "")).join(".");
  }
  return null;
}
