/**
 * The client's names of files, and the real ones (ADR 0068).
 *
 * An editor names a file by the path it was opened by, which can go through a
 * symbolic link. The index knows each file by its real path alone, and a file
 * known by two names has its uses in two places: a rename then left some out
 * without a message (#407). So names are changed here, where messages come in
 * and go out, and nothing behind this place sees a name through a link.
 */

import type { Connection } from "vscode-languageserver/node";
import { canonicalUri, normalizeUri, pathToUri, uriToPath } from "./util/uri";

/** What holds text of a file or of the user, and never the name of one. */
const TEXTS: ReadonlySet<string> = new Set(["text", "newText", "insertText", "value", "message"]);
/** A file that is renamed or watched: with a link, that is the link and not what it leads to. */
const NAMES_OF_LINKS: ReadonlySet<string> = new Set(["oldUri", "newUri"]);

type Rename = (uri: string, key: string) => string;
type Handler = (params: unknown, ...rest: unknown[]) => unknown;

/** A copy of a message with each URI of a file in it changed, those that are keys included. */
function withUris(message: unknown, rename: Rename, key = ""): unknown {
  if (typeof message === "string") return message.startsWith("file:") && !TEXTS.has(key) ? rename(message, key) : message;
  if (typeof message !== "object" || message === null) return message;
  // The numbers of semantic tokens.
  if (Array.isArray(message)) return typeof message[0] === "number" ? message : message.map(one => withUris(one, rename, key));
  // An error, a token, the type of a request.
  if (Object.getPrototypeOf(message) !== Object.prototype) return message;
  return Object.fromEntries(Object.entries(message).map(([name, value]) =>
    [withUris(name, rename), withUris(value, rename, name)]));
}

/** The same path in another spelling, such as `%28` for `(`, is no other name. */
const unlessSamePath = (uri: string, real: string): string => uriToPath(real) === uriToPath(uri) ? uri : real;

/** `file://server/x.pike` and a name with `%2F` have no path on this machine. */
function namesFileHere(uri: string): boolean {
  try {
    uriToPath(uri);
    return true;
  } catch {
    return false;
  }
}

/** The real name of a file, or of a link to one, below folders that may be links. */
function realName(uri: string, isLinkItself: boolean): string {
  if (!namesFileHere(uri)) return uri;
  const inRealFolder = canonicalUri(uri);
  return unlessSamePath(uri, isLinkItself ? inRealFolder : normalizeUri(inRealFolder));
}

class FileNames {
  /** By the name inside: the document's name for the client. Kept when it closes, for what is said about it afterwards. */
  private readonly documents = new Map<string, { client: string; isOpen: boolean }>();
  /** By the client's name: the name inside. */
  private readonly inside = new Map<string, string>();
  private folders: { of: string; pairs: [real: string, client: string][] } = { of: "", pairs: [] };

  constructor(private readonly clientFolders: () => readonly string[]) {}

  /** A file has one document under its real name. Opened again by another name, that document keeps the client's. */
  open(uri: string): void {
    const real = realName(uri, false);
    const isTaken = (name: string): boolean => this.documents.get(name)?.isOpen === true;
    const name = [real, uri, this.documents.get(real)?.client ?? uri].find(name => !isTaken(name)) ?? uri;
    this.inside.set(uri, name);
    this.documents.set(name, { client: uri, isOpen: true });
  }

  close(uri: string): void {
    const document = this.documents.get(this.inside.get(uri) ?? uri);
    if (document) document.isOpen = false;
    this.inside.delete(uri);
  }

  readonly toReal: Rename = (uri, key) =>
    NAMES_OF_LINKS.has(key) ? realName(uri, true) : this.inside.get(uri) ?? realName(uri, false);

  readonly toRealLink: Rename = uri => realName(uri, true);

  readonly toClient: Rename = (uri) => {
    const document = this.documents.get(uri);
    if (document && (document.isOpen || realName(document.client, false) === uri)) return document.client;
    const [real, client] = this.pairs().find(([real]) => uri === real || uri.startsWith(`${real}/`)) ?? ["", ""];
    return client + uri.slice(real.length);
  };

  /** Is every name the same on both sides? Then no answer has to be read. */
  isPlain(): boolean {
    return this.pairs().every(([real, client]) => real === client)
      && [...this.documents].every(([name, { client }]) => name === client);
  }

  /** The folders, the innermost first. One that the client has by its real name too keeps that. */
  private pairs(): [real: string, client: string][] {
    const of = this.clientFolders().join("\n");
    if (of !== this.folders.of) {
      const names = this.clientFolders().map(folder => pathToUri(folder).replace(/\/$/, ""));
      const byReal = new Map(names.map(name => [unlessSamePath(name, normalizeUri(name)), name]));
      for (const name of names) if (byReal.has(name)) byReal.set(name, name);
      this.folders = { of, pairs: [...byReal].sort(([a], [b]) => b.length - a.length) };
    }
    return this.folders.pairs;
  }
}

/** The same connection, with the real names of files on this side of it and the client's on the other. */
export function withRealNames(connection: Connection, clientFolders: () => readonly string[]): Connection {
  const names = new FileNames(clientFolders);
  const outward = (message: unknown): unknown => names.isPlain() ? message : withUris(message, names.toClient);
  const listening = (event: string, handler: Handler): Handler => (params, ...rest) => {
    const { uri = "" } = (params as { textDocument?: { uri?: string } } | null)?.textDocument ?? {};
    if (event === "onDidOpenTextDocument") names.open(uri);
    const real = withUris(params, event === "onDidChangeWatchedFiles" ? names.toRealLink : names.toReal);
    const answer = handler(real, ...rest);
    if (event === "onDidCloseTextDocument") names.close(uri);
    return answer instanceof Promise ? answer.then(outward) : outward(answer);
  };
  return new Proxy(connection, { get: (target, name) => translated(target, String(name), Reflect.get(target, name), listening, outward) });
}

/** The folders come as the client writes them: which ones are links is read from them. */
const UNTRANSLATED: ReadonlySet<string> = new Set(["onInitialize", "onDidChangeWorkspaceFolders"]);

function translated(
  target: object, name: string, member: unknown,
  listening: (event: string, handler: Handler) => Handler, outward: (message: unknown) => unknown,
): unknown {
  if (/^(?:workspace|window|languages)$/.test(name)) {
    return new Proxy(member as object, { get: (part, of) => translated(part, String(of), Reflect.get(part, of), listening, outward) });
  }
  if (typeof member !== "function" || UNTRANSLATED.has(name)) return member;
  if (/^on[A-Z]/.test(name)) {
    return (...args: unknown[]) => member.apply(target, args.map(arg => typeof arg === "function" ? listening(name, arg as Handler) : arg));
  }
  if (/^send[A-Z]/.test(name)) return (...args: unknown[]) => member.apply(target, args.map(outward));
  return member;
}
