/**
 * Classes Roxen makes global before it compiles anything else.
 *
 * `inherit Protocol;` in a Roxen file names nothing the file inherits or
 * imports. base_server/roxenloader.pike compiles prototypes.pike and calls
 * add_constant() for every identifier in it, and roxen.pike, fonts.pike,
 * config_userdb.pike and cache.pike then add or replace a few by the same
 * call. Those calls run at server start, so the mapping is written down here.
 */

import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Globals whose final add_constant() is outside prototypes.pike. */
const DECLARING_FILE: ReadonlyMap<string, string> = new Map([
  ["AdminUser", "config_userdb.pike"],
  ["CacheEntry", "cache.pike"],
  ["Font", "fonts.pike"],
  ["FontHandler", "fonts.pike"],
  ["Protocol", "roxen.pike"],
  ["SSLProtocol", "roxen.pike"],
  ["StartTLSProtocol", "roxen.pike"],
]);

/** The file that declares the global class `name`, if it is one at all. */
export function roxenGlobalClassFile(roxenHome: string, name: string): string {
  const file = DECLARING_FILE.get(name) ?? "prototypes.pike";
  return pathToFileURL(join(roxenHome, "server", "base_server", file)).href;
}
