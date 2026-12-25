/**
 * Names Roxen's loader makes global before it compiles anything else.
 *
 * `RequestID id;` or `report_debug("…")` in a Roxen file names nothing the
 * file declares, inherits or imports: base_server/roxenloader.pike, roxen.pike,
 * fonts.pike, cache.pike and config_userdb.pike call add_constant() for it.
 * Those calls run at server start, so the mapping is written down here
 * (ADR 0044). Pike 8.0.1116 searches these names after a file's own, inherited
 * and imported ones and before the module path.
 *
 * Written from Roxen 6.1.248. With another version a name can be missing or
 * lead nowhere; the tests that run with ROXEN_HOME compare the table with that
 * tree in both directions. `rm`, `mv` and `file_stat` are registered only as
 * `r_rm`, `r_mv` and `r_file_stat`.
 */

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { SymbolTable } from "./symbolTable";
import { ROXEN_ACTIVATION_HEADERS } from "./roxenActivation";
import { normalizeUri } from "../util/uri";

/** What a global name stands for. */
export type RoxenGlobal =
  /** A declaration at the top level of a base_server file. */
  | { kind: "declaration"; uri: string; name: string }
  /** The object (`roxen`) or program (`Configuration`) a whole file compiles to. */
  | { kind: "file"; uri: string; isObject: boolean }
  /** A module path, as `add_constant("capitalize", String.capitalize)`. */
  | { kind: "module"; path: string }
  /** A value written inside the add_constant() call itself. */
  | { kind: "registration"; uri: string; name: string; returns?: string };

const LOADER = "base_server/roxenloader.pike";

/** Globals declared under their own name, by the file that declares them. */
const DECLARED_IN: Readonly<Record<string, readonly string[]>> = {
  [LOADER]: [
    "parse_html", "parse_html_lines", "connect_to_my_mysql", "clear_connect_to_my_mysql_cache",
    "get_cvs_id", "add_cvs_ids", "describe_backtrace", "call_out", "mark_fd", "isodate",
    "LocaleString", "open", "roxen_path", "roxen_version", "roxen_is_cms", "roxen_product_name",
    "roxen_product_code", "lopen", "lfile_stat", "lfile_path", "report_notice", "report_debug",
    "report_warning", "report_error", "report_fatal", "report_notice_for", "report_warning_for",
    "report_error_for", "report_fatal_for", "report_warning_sparsely", "report_error_sparsely",
    "roxen_perror", "mkdirhier", "r_cp", "r_get_dir", "r_is_file", "r_is_dir", "r_is_link",
    "r_exist", "r_read_bytes", "ErrorContainer", "euid_egid_lock", "Privs", "spawne",
    "spawn_pike", "popen", "init_logger", "verify_password", "crypt_password",
  ],
  "base_server/cache.pike": [
    "cache_clear_deltas", "cache_set", "cache_lookup", "cache_peek", "cache_remove",
    "cache_expire", "cache_expire_by_prefix", "cache_entries", "cache_indices", "CacheEntry",
  ],
  "base_server/fonts.pike": [
    "FontHandler", "Font", "get_font", "available_font_versions", "describe_font_type",
    "resolve_font", "available_fonts",
  ],
  "base_server/config_userdb.pike": ["AdminUser"],
  "base_server/module_support.pike": ["ModuleInfo", "load"],
  "base_server/roxen.pike": ["Protocol", "SSLProtocol", "StartTLSProtocol"],
  "etc/roxen_master.pike": ["add_dump_constant"],
  "etc/include/stat.h": ["ST_MTIME", "ST_CTIME", "ST_SIZE"],
};

/** Globals registered under another name than their declaration's. */
const RENAMED: Readonly<Record<string, readonly [file: string, declaration: string]>> = {
  cd: [LOADER, "restricted_cd"],
  exit: [LOADER, "trace_exit"],
  werror: [LOADER, "roxen_perror"],
  perror: [LOADER, "roxen_perror"],
  roxen_popen: [LOADER, "popen"],
  r_rm: [LOADER, "rm"],
  r_mv: [LOADER, "mv"],
  r_file_stat: [LOADER, "file_stat"],
  roxen_dist_version: [LOADER, "dist_version"],
  roxen_dist_os: [LOADER, "dist_os"],
  cache_clear: ["base_server/cache.pike", "cache_expire"],
  CFUserDBModule: ["base_server/config_userdb.pike", "config_userdb_module"],
  ___LogFormat: ["base_server/roxen.pike", "LogFormat"],
};

const FILE_OBJECTS: Readonly<Record<string, string>> = {
  roxen: "base_server/roxen.pike",
  cache: "base_server/cache.pike",
  roxenloader: LOADER,
  Master: "etc/roxen_master.pike",
};

/** Modules registered as globals, from Pike's own library. */
const MODULE_PATHS: Readonly<Record<string, string>> = {
  capitalize: "String.capitalize",
  hsv_to_rgb: "Colors.hsv_to_rgb",
  rgb_to_hsv: "Colors.rgb_to_hsv",
  parse_color: "Colors.parse_color",
  color_name: "Colors.color_name",
  colors: "Colors",
  NewLDAP: "Protocols.LDAP",
};

/** Lambdas and other values that exist only inside the add_constant() call, in the loader when no file is said. */
const REGISTERED_VALUES: Readonly<Record<string, { file?: string; returns?: string }>> = {
  roxenp: { returns: "roxen" },
  Stat: {},
  grbz: {},
  _cur_rxml_context: {},
  roxen_release: {},
  // Set for `#if constant(NAME)` only.
  WS_REPLICATE: { file: "base_server/roxen.pike" },
  __pragma_save_parent__: {},
  __ROXEN_SUPPORTS_IPV6__: {},
  ROXEN_MYSQL_SUPPORTS_UNICODE: {},
  HAVE_OLD__Roxen_make_http_headers: {},
  PIKE_MODULE_RELOC: {},
  has_Image_TTF: {},
  __rbf: {},
};

/** What the loader registers and the table leaves out, with the reason. */
export const LOADER_LEFT_OUT: Readonly<Record<string, string>> = {
  ...Object.fromEntries(["callablep", "getppid", "getuid", "getgid", "geteuid", "getegid", "gethostname", "uname", "chroot"]
    .map(name => [name, "a builtin, replaced only where Pike lacks it"])),
  _disable_threads: "a builtin, which the loader wraps",
  destruct: "a builtin, replaced only with TRACE_DESTRUCT",
  throw: "a builtin, replaced only with INTERNAL_ERROR_DEBUG",
  http_decode_string: "written in C",
  RoxenModule: "the class of prototypes.pike, registered again under its own name",
};

const FILE_OF_DECLARATION: ReadonlyMap<string, string> = new Map(
  Object.entries(DECLARED_IN).flatMap(([file, names]) => names.map(name => [name, file] as const)),
);

/** The names prototypes.pike keeps to itself (its `ignore_identifiers`). */
const PROTOTYPES_IGNORED: ReadonlySet<string> = new Set(["cvs_version", "Roxen", "ignore_identifiers"]);
const PROTOTYPES = "base_server/prototypes.pike";
const CONFIGURATION = "base_server/configuration.pike";

/** Every name the table spells out, for the test that checks it against a real tree. */
export const LOADER_GLOBAL_NAMES: readonly string[] = [
  ...FILE_OF_DECLARATION.keys(), ...Object.keys(RENAMED), ...Object.keys(FILE_OBJECTS),
  ...Object.keys(MODULE_PATHS), ...Object.keys(REGISTERED_VALUES), "Configuration",
];

function own<T>(record: Readonly<Record<string, T>>, name: string): T | undefined {
  return Object.hasOwn(record, name) ? record[name] : undefined;
}

/**
 * What the global `name` stands for in the file `fromUri`, or null when the
 * loader does not spell the name out. prototypes.pike is not consulted here:
 * it exports whatever it declares, see `exportsRoxenPrototype`.
 */
export function roxenLoaderGlobal(roxenHome: string, name: string, fromUri: string): RoxenGlobal | null {
  const uriOf = (file: string) => normalizeUri(pathToFileURL(join(roxenHome, "server", file)).href);

  const fileObject = own(FILE_OBJECTS, name);
  if (fileObject) return { kind: "file", uri: uriOf(fileObject), isObject: true };
  const declaring = FILE_OF_DECLARATION.get(name);
  if (declaring) return { kind: "declaration", uri: uriOf(declaring), name };
  const renamed = own(RENAMED, name);
  if (renamed) return { kind: "declaration", uri: uriOf(renamed[0]), name: renamed[1] };
  const path = own(MODULE_PATHS, name);
  if (path) return { kind: "module", path };
  const value = own(REGISTERED_VALUES, name);
  if (value) return { kind: "registration", uri: uriOf(value.file ?? LOADER), name, returns: value.returns };
  // roxen.pike replaces the prototype once configuration.pike is compiled, so
  // only configuration.pike itself (`inherit Configuration;`) sees the old one.
  if (name === "Configuration" && fromUri !== uriOf(CONFIGURATION)) {
    return { kind: "file", uri: uriOf(CONFIGURATION), isObject: false };
  }
  return null;
}

/**
 * Does the loader make the declaration `declared` of `uri` global as `name`?
 * The name is a string in the add_constant() call, which a rename leaves.
 */
export function isLoaderGlobal(roxenHome: string, name: string, uri: string, declared: string): boolean {
  const global = roxenLoaderGlobal(roxenHome, name, uri);
  return global?.kind === "declaration" && global.uri === normalizeUri(uri) && global.name === declared;
}

/** The file whose public declarations the loader exports wholesale. */
export function roxenPrototypesUri(roxenHome: string): string {
  return pathToFileURL(join(roxenHome, "server", PROTOTYPES)).href;
}

/**
 * True when the loader's `foreach (indices (prototypes), string id)` exports a
 * declaration of prototypes.pike: every identifier visible from outside.
 */
export function exportsRoxenPrototype(name: string, modifiers: readonly string[] | undefined): boolean {
  if (PROTOTYPES_IGNORED.has(name)) return false;
  return !(modifiers ?? []).some(m => m === "protected" || m === "private" || m === "static");
}

/** Files that run before, or without, the loader's add_constant() calls. */
const OUTSIDE_LOADER = [
  /^server\/ntroxenloader\.pike$/, /^server\/base_server\/roxenloader\.pike$/, /^server\/(bin|tools)\//,
];

/**
 * True when a file is compiled with the loader's globals in place: it lies in
 * the Roxen tree, or it carries one of the markers of a Roxen module. A Roxen
 * merely installed on the machine must not lend its names to other projects.
 */
export function seesRoxenGlobals(roxenHome: string, table: SymbolTable, uri: string): boolean {
  const homePrefix = normalizeUri(pathToFileURL(roxenHome).href) + "/";
  if (uri.startsWith(homePrefix)) {
    const path = uri.slice(homePrefix.length);
    return !OUTSIDE_LOADER.some(pattern => pattern.test(path));
  }
  return table.declarations.some(decl =>
    (decl.kind === "include" && ROXEN_ACTIVATION_HEADERS.includes(decl.name.slice(1, -1))) ||
    (decl.kind === "inherit" && decl.name === '"module"') ||
    (decl.kind === "constant" && decl.name === "module_type"));
}

