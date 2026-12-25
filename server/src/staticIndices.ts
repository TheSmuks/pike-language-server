/** The indices of Pike's library and of Roxen that are bundled with the server. */

import type { Connection } from "vscode-languageserver/node";
import * as bundledData from "./bundledData";
import { asRoxenIndex, type RoxenIndexData } from "./features/roxenIndex";
import { logWarn } from "./util/errorLog.js";
import { loadPredefAutodocIndex, loadPredefBuiltinIndex, loadStdlibAutodocIndex } from "./util/staticDataValidation.js";

export function loadStaticIndices(connection: Connection) {
  return {
    stdlibIndex: loadStdlibAutodocIndex(bundledData.stdlibAutodoc, connection),
    predefBuiltins: loadPredefBuiltinIndex(bundledData.predefBuiltins, connection),
    predefAutodoc: loadPredefAutodocIndex(bundledData.predefAutodoc, connection),
    roxenIndex: loadRoxenIndex(connection),
  };
}

/**
 * Validate and return the bundled Roxen index.
 *
 * `asRoxenIndex` already degrades to an empty index on a malformed file, but
 * silently — and silence here looks exactly like "this file is not a Roxen
 * file", which is the state a user would spend a long time trying to explain.
 * The other three static indices say what a failed load costs; this one now
 * does too.
 */
function loadRoxenIndex(connection: Connection): RoxenIndexData {
  const index = asRoxenIndex(bundledData.roxenIndex);
  if (Object.keys(index.symbols).length > 0) return index;

  logWarn(
    connection,
    "roxen-index.json validation failed — Roxen constants and API symbols will be unavailable",
  );
  return index;
}
