/** The C symbols of one Pike release: what it can name, and where its sources declare that. */

import { execFile, execFileSync } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { splitPath } from "../../server/src/features/cSymbols";
import { canonicalizeType } from "../stdlib-runtime-reconcile";
import { documentedSymbols, type DocumentedSymbol } from "./documentation";
import { SourceTree, sourcePosition, type DeclarationKind, type SourceDeclaration } from "./sources";

const run = promisify(execFile);
const OUTPUT_MAX = 64 * 1024 * 1024;
const PROCESSES_MAX = 4;

interface RuntimeClass { defined: string; members: [name: string, type: string][]; inherits: string[] }
interface RuntimeName { path: string; kind: "module" | "function" | "constant"; type: string; defined: string; declared?: string }
interface Runtime {
  classes: Record<string, RuntimeClass>;
  paths: Record<string, string>;
  inherits: Record<string, string[]>;
  names: RuntimeName[];
}

export interface CSymbol {
  kind: DocumentedSymbol["kind"];
  signature: string;
  markdown: string;
  file: string | null;
  line: number | null;
}

export interface VersionSymbols {
  symbols: Map<string, CSymbol>;
  /** Another path of the same symbol, or of the class whose members it has. */
  aliases: Map<string, string>;
  /** The classes whose members a class or module has too. */
  inherits: Map<string, string[]>;
  missing: { file: string[]; line: string[] };
}

interface Place { file: string | null; line: number | null }
interface Found { kind: CSymbol["kind"]; signature: string; file: string | null; near: number | null; declared?: string }
type Placed = SourceDeclaration & { file: string };

const lastName = (path: string): string => splitPath(path)[1];
const holderOf = (path: string): string => splitPath(path)[0];

async function readRuntime(pike: string): Promise<Runtime> {
  const script = join(import.meta.dir, "names.pike");
  const roots = execFileSync(pike, [script, "roots"], { encoding: "utf8" }).split("\n");
  const queue = ["efuns", ...roots];
  const runtime: Runtime = { classes: {}, paths: {}, inherits: {}, names: [] };
  // Bounded by the modules. By name, because the order in which the processes end must not show in the index.
  const answers = new Map<string, Runtime>();
  const work = async (): Promise<void> => {
    // Bounded: each step takes one of the names off the queue.
    for (let name = queue.shift(); name; name = queue.shift()) {
      try {
        const { stdout } = await run(pike, [script, name], { encoding: "utf8", timeout: 60_000, maxBuffer: OUTPUT_MAX });
        answers.set(name, JSON.parse(stdout) as Runtime);
      } catch (error) {
        console.warn(`  ${name}: not described (${String(error).split("\n")[0]})`);
      }
    }
  };
  await Promise.all(Array.from({ length: PROCESSES_MAX }, work));
  for (const [, { classes, paths, inherits, names }] of [...answers].sort(([a], [b]) => a < b ? -1 : 1)) {
    Object.assign(runtime.classes, classes);
    Object.assign(runtime.paths, paths);
    Object.assign(runtime.inherits, inherits);
    runtime.names.push(...names);
  }
  runtime.names.sort((a, b) => a.path < b.path ? -1 : 1);
  return runtime;
}

function readDocumentation(pike: string, tree: SourceTree): DocumentedSymbol[] {
  const files = tree.files.filter(file => /\.c(?:mod)?$/.test(file));
  const output = execFileSync(pike, [join(import.meta.dir, "autodoc.pike"), tree.root], {
    input: files.join("\n"), encoding: "utf8", maxBuffer: OUTPUT_MAX, stdio: ["pipe", "pipe", "ignore"],
  });
  const xml = JSON.parse(output) as Record<string, string>;
  return files.flatMap(file => xml[file] ? documentedSymbols(file, xml[file]) : []);
}

export async function versionSymbols(pike: string, sourceRoot: string): Promise<VersionSymbols> {
  const tree = new SourceTree(sourceRoot);
  const documented = readDocumentation(pike, tree);
  return new Joiner(tree, documented, await readRuntime(pike)).join();
}

/** Joins what Pike names with what its sources document and register. */
class Joiner {
  // All bounded by the names of one Pike release.
  private readonly documentedAt = new Map<string, DocumentedSymbol[]>();
  private readonly result: VersionSymbols = {
    symbols: new Map(), aliases: new Map(), inherits: new Map(), missing: { file: [], line: [] },
  };
  /** From the key of a class to the path it goes by here. */
  private readonly classPaths = new Map<string, string>();
  /** From that path to the names of the class: `Array.Iterator` is `array_iterator` in the source. */
  private readonly classNames = new Map<string, string[]>();

  private readonly modules: Set<string>;

  constructor(
    private readonly tree: SourceTree,
    private readonly documented: DocumentedSymbol[],
    private readonly runtime: Runtime,
  ) {
    this.modules = new Set(runtime.names.filter(name => name.kind === "module").map(({ path }) => path));
    for (const symbol of documented) {
      const known = this.documentedAt.get(symbol.path);
      if (known) known.push(symbol); else this.documentedAt.set(symbol.path, [symbol]);
    }
  }

  join(): VersionSymbols {
    this.nameClasses();
    const classes = [...this.classPaths].map(([key, path]) => ({ path, described: this.runtime.classes[key] }));
    for (const { path, described } of classes) this.addClass(path, described);
    for (const { path, described } of classes) this.addMembers(path, described);
    for (const name of this.runtime.names) this.addName(name);
    for (const symbol of this.documented) this.addDocumented(symbol);
    for (const [path, keys] of Object.entries(this.runtime.inherits)) this.addInherits(path, keys);
    return this.result;
  }

  /** One path for each class. Classes that one declaration in the source makes are one. */
  private nameClasses(): void {
    const byDeclaration = new Map<string, { keys: string[]; paths: string[] }>();
    const pathsOf = new Map<string, string[]>();
    for (const [path, key] of Object.entries(this.runtime.paths)) pathsOf.set(key, [...pathsOf.get(key) ?? [], path]);
    // Sorted: Pike gives its mappings in another order each time.
    for (const [key, { defined }] of Object.entries(this.runtime.classes).sort(([a], [b]) => a < b ? -1 : 1)) {
      const paths = pathsOf.get(key) ?? [];
      const name = lastName((paths[0] ?? key.slice(0, key.indexOf(" "))).replace(/->/g, "."));
      const { file, line } = this.place(defined, name);
      const isOwnDeclaration = file && line && /\.c$/.test(file) || file && line && this.tree.lines(file)[line - 1]?.includes(`PIKECLASS ${name}`);
      const declaration = isOwnDeclaration ? `${defined} ${name}` : key;
      const group = byDeclaration.get(declaration) ?? { keys: [], paths: [] };
      group.keys.push(key);
      group.paths.push(...paths);
      byDeclaration.set(declaration, group);
    }
    for (const { keys, paths } of byDeclaration.values()) {
      const best = [...paths].sort((a, b) => this.rank(a) - this.rank(b) || (a < b ? -1 : 1))[0];
      if (!best) continue;
      this.classNames.set(best, [...new Set(paths.map(lastName))]);
      for (const key of keys) this.classPaths.set(key, best);
      for (const path of paths) if (path !== best) this.result.aliases.set(path, best);
    }
  }

  /** Documented names first, then short ones, those of a module written in C, and those that are not internal. */
  private rank(path: string): number {
    return (this.documentedAt.has(path) ? 0 : 1000) + (this.modules.has(path.split(".")[0]) ? 0 : 5) + path.split(".").length * 10 + (path.match(/(?:^|\.)_/g)?.length ?? 0);
  }

  /**
   * A position Pike gives, as a file of the tree. The build's directories are
   * in front of it, and a class out of a template has the line of the template
   * with the file that includes it.
   */
  private place(defined: string, name: string): { file: string | null; line: number | null } {
    const { path, line } = sourcePosition(defined);
    if (!path || !this.tree.files.includes(path) || /^src\/(?:module|dynamic_load)\.c$/.test(path)) return { file: null, line: null };
    if (!line || !path.endsWith(".cmod") || this.tree.names(path, line, name)) return { file: path, line };
    const template = this.tree.files.find(file => file.endsWith(".H") && dirname(file) === dirname(path) &&
      /^\s*PIKECLASS\b/.test(this.tree.lines(file)[line - 1] ?? "") && this.tree.names(file, line, name));
    return template ? { file: template, line } : { file: path, line: null };
  }

  private addClass(path: string, described: RuntimeClass): void {
    const own = lastName(path);
    const declared = [own, ...this.classNames.get(path) ?? []].find((name) => {
      const { file, line } = this.place(described.defined, name);
      return file && line && this.tree.declarations(file).some(at => at.by === "PIKECLASS" && at.name === name && at.line === line);
    });
    const { file, line } = this.place(described.defined, declared ?? own);
    this.add(path, { kind: "class", signature: `class ${own}`, file, near: line, declared });
    this.addInherits(path, described.inherits);
  }

  private addMembers(path: string, described: RuntimeClass): void {
    const { file, line } = this.place(described.defined, lastName(path));
    for (const [name, type] of described.members) {
      const member = `${path}.${name}`;
      if (this.result.symbols.has(member) || this.result.aliases.has(member)) continue;
      this.add(member, { kind: memberKind(type), signature: readable(type), file, near: line });
    }
  }

  private addInherits(path: string, keys: string[]): void {
    const parents = keys.flatMap(key => this.classPaths.get(key) ?? []).filter(parent => parent !== path);
    if (parents.length > 0) this.result.inherits.set(path, [...new Set(parents)].sort());
  }

  private addName({ path, kind, type, defined, declared }: RuntimeName): void {
    if (this.result.symbols.has(path)) return;
    const { file, line } = this.place(defined, declared ?? lastName(path));
    this.add(path, { kind, signature: kind === "module" ? `module ${path}` : readable(type), file, near: line, declared });
  }

  private addDocumented({ path, kind, signatures }: DocumentedSymbol): void {
    if (this.result.symbols.has(path) || this.result.aliases.has(path)) return;
    this.add(path, { kind, signature: signatures.join("\n"), file: null, near: null });
  }

  private add(path: string, { kind, signature, file, near, declared }: Found): void {
    const documented = this.documentationOf(path, file);
    const name = declared ?? lastName(path);
    const place = documented?.line
      ? { file: documented.file, line: this.tree.lineNaming(documented.file, documented.line, lastName(path)) }
      : this.declaration(path, name, { kind, file: file ?? documented?.file ?? null, near });
    this.result.symbols.set(path, {
      kind, file: place.file, line: place.line, markdown: documented?.markdown ?? "",
      signature: documented?.signatures.join("\n") || signature,
    });
    if (!place.file) this.result.missing.file.push(path);
    else if (!place.line) this.result.missing.line.push(`${path} ${place.file}`);
  }

  /** `Stdio.Fd.read` documents `_Stdio.Fd.read`: the names below the module are the same, and the directory. */
  private documentationOf(path: string, file: string | null): DocumentedSymbol | undefined {
    const own = this.documentedAt.get(path);
    if (own) return own.find(symbol => symbol.file === file) ?? own[0];
    if (!file) return undefined;
    const [holder, name] = splitPath(path);
    const tail = `${lastName(holder)}.${name}`;
    const same = this.documented.filter(symbol =>
      (symbol.path === tail || symbol.path.endsWith(`.${tail}`)) && dirname(symbol.file) === dirname(file) && holder.includes("."));
    return same.length === 1 ? same[0] : undefined;
  }

  /** The one place that registers the name: in the file itself, else in its directory. */
  private declaration(path: string, name: string, { kind, file, near }: Omit<Found, "signature">): Place {
    const candidates = file
      ? this.tree.files.filter(candidate => candidate.startsWith(`${dirname(file)}/`) && (file.split("/").length > 2 || !candidate.includes("/", 4)))
      : this.moduleFiles(path);
    if (kind === "module" && !holderOf(path)) return this.moduleStart(this.moduleFiles(path)) ?? { file, line: null };
    const wanted: DeclarationKind = kind === "class" || kind === "module" ? kind : "registration";
    for (const files of [file ? [file] : [], candidates]) {
      const found = files.flatMap(candidate => this.tree.declarations(candidate)
        .filter(declared => declared.name === name && declared.kind === wanted)
        .map(declared => ({ file: candidate, ...declared })));
      const chosen = this.choose(found, path, near, file);
      if (chosen) return chosen;
      if (found.length > 0 && found.every(place => place.file === found[0].file)) return { file: found[0].file, line: null };
    }
    // Pike gives the file that sets the module up for a class that another file adds.
    if (file) return this.tree.text(file).includes(name.replace("`", "")) ? { file, line: null } : { file, line: null, ...this.mentionedIn(candidates, name) };
    // `chmod` is a global function that the module `system` registers.
    const global = holderOf(path) ? [] : this.registeredAnywhere(name);
    return global.length === 1 ? global[0] : this.onlyMention(candidates, name);
  }

  private registeredAnywhere(name: string): Place[] {
    return this.tree.files.filter(file => this.tree.text(file).includes(name)).flatMap(file => this.tree.declarations(file)
      .filter(declared => declared.name === name && /efun/i.test(declared.by)).map(({ line }) => ({ file, line })));
  }

  private mentionedIn(files: string[], name: string): Place | null {
    const found = this.onlyMention(files, name);
    return found.file ? found : null;
  }

  /** A name that is written as a string in one file only is registered there, by a macro the scan does not know. */
  private onlyMention(files: string[], name: string): Place {
    const mentions = files.flatMap(file => this.tree.text(file).includes(`"${name}"`)
      ? this.tree.lines(file).flatMap((text, index) => text.includes(`"${name}"`) ? [{ file, line: index + 1 }] : []) : []);
    if (new Set(mentions.map(({ file }) => file)).size !== 1) return { file: null, line: null };
    return { file: mentions[0].file, line: null };
  }

  /** The function that sets the module up. The directory has the module's name. */
  private moduleStart(files: string[]): Place | null {
    for (const file of files) {
      const index = this.tree.lines(file).findIndex(text => /^\s*PIKE_MODULE_INIT\b/.test(text));
      if (index >= 0) return { file, line: index + 1 };
    }
    return null;
  }

  private choose(all: Placed[], path: string, near: number | null, file: string | null): Placed | null {
    const found = preferred(all, path);
    if (found.length < 2) return found[0] ?? null;
    // `ADD_EFUN("getuid", f_getuid` and `ADD_FUNCTION2("getuid", f_getuid` are one function.
    const [first] = found;
    if (first.target && found.every(({ target, file: other }) => target === first.target && other === first.file)) return first;
    const module = lastName(holderOf(path)).replace(/^_+/, "").toLowerCase();
    const inNamesake = found.filter(place => [module, `${module}s`].includes(basename(place.file).replace(/\.\w+$/, "").toLowerCase()));
    if (inNamesake.length === 1) return inNamesake[0];
    if (!near || !file) return null;
    return this.inClass(found.filter(place => place.file === file), near, file);
  }

  /**
   * Of several registrations in the file of a class, the one of that class. A
   * `.c` file is given with the line that ends the class, a `.cmod` with the
   * line that begins it.
   */
  private inClass(found: Placed[], near: number, file: string): Placed | null {
    const lines = this.tree.lines(file);
    if (file.endsWith(".cmod")) {
      const end = blockEnd(lines, near);
      const inside = found.filter(({ line }) => line >= near && line <= end);
      return inside.length === 1 ? inside[0] : null;
    }
    let start = near - 1;
    // Bounded: goes up to the first line.
    while (start > 0 && !/start_new_program|START_NEW_PROGRAM/.test(lines[start - 1])) start--;
    const inside = found.filter(({ line }) => line >= start && line <= near);
    return start > 0 && inside.length === 1 ? inside[0] : null;
  }

  /** The files a module is made of. What is not in a directory of its own is part of Pike itself. */
  private moduleFiles(path: string): string[] {
    const plain = (name: string): string => name.replace(/^_+/, "").toLowerCase();
    const root = plain(path.split(".")[0]);
    const directory = root === "httpaccept" ? "httploop" : root;
    const own = holderOf(path) || this.modules.has(path)
      ? this.tree.files.filter(file => file.split("/").length > 3 && plain(file.split("/")[2]) === directory) : [];
    return own.length > 0 ? own : this.tree.files.filter(file => file.split("/").length === 2);
  }
}

/** The declarations of the best sort there is: code before comments, and those comments before what only passes the name on. */
function preferred(found: Placed[], path: string): Placed[] {
  const isGlobal = !holderOf(path);
  const cost = ({ by }: Placed): number => {
    if (by === "PIKECLASS" || by === "PIKEFUN" || by === "DECLARE_ERROR") return 0;
    if (by === "document") return 1;
    return /efun/i.test(by) === isGlobal ? 2 : 3;
  };
  const least = Math.min(...found.map(cost));
  return found.filter(place => cost(place) === least);
}

/** The line of the `}` that closes the block after `start`. */
function blockEnd(lines: string[], start: number): number {
  let depth = 0;
  // Bounded by the file.
  for (let line = start; line <= lines.length; line++) {
    for (const [brace] of lines[line - 1].replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)'/g, "").matchAll(/[{}]/g)) {
      depth += brace === "{" ? 1 : -1;
      if (depth === 0) return line;
    }
  }
  return lines.length;
}

function memberKind(type: string): CSymbol["kind"] {
  if (/^(?:scope\(\d+,\s*)?function\(.*: object\(is [^)]*(?:\(\)[^)]*)*\)\)$/.test(type) && type.startsWith("program")) return "class";
  if (type.startsWith("program")) return "class";
  return /^(?:scope|function)/.test(type) ? "function" : "variable";
}

/** `object(is _static_modules.Gmp()->mpz)` is `Gmp.mpz` to a reader. */
function readable(type: string): string {
  return canonicalizeType(type)
    .replace(/\bstring\(\d+\.\.\d+\)/g, "string")
    .replace(/object\((?:is|implements) ([\w.]+(?:\(\)->[\w.]+)*)\)/g, (_, name: string) => name.replace(/^_static_modules\./, "").replace(/\(\)->/g, "."))
    .replace(/^scope\(\d+,\s*(.*)\)$/s, "$1");
}
