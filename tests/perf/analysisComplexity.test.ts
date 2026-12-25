/**
 * Complexity guards for what runs per keystroke: parse diagnostics, the symbol
 * table build and the lint rules.
 *
 * Goal: a pass that goes back to visiting every node from JS, or to scanning a
 * list once per element, fails here. Method: count operations, never time. The
 * web-tree-sitter accessors that cross into WASM are wrapped with a counter,
 * and arrays are wrapped in a Proxy that counts element reads. Counts are
 * exact, so the limits hold on any machine.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Node, TreeCursor } from "web-tree-sitter";
import { getParseDiagnostics } from "../../server/src/features/diagnostics";
import { CandidateFinder, COMPILE_NODES_MAX } from "../../server/src/features/diagnosticCandidates";
import { mergeDiagnostics } from "../../server/src/features/diagnosticUtils";
import type { PikeDiagnostic } from "../../server/src/features/pikeWorkerTypes";
import { runLintRules } from "../../server/src/features/lintRules";
import { findScopeForNode } from "../../server/src/features/scope-helpers-lookup";
import { buildSymbolTable, type BuildState, type SymbolTable } from "../../server/src/features/symbolTable";
import { deleteTree, initParser, parse } from "../../server/src/parser";

const FUNCTIONS = 400;

/** Many functions with locals, calls and expressions: the shape of real files. */
function manyFunctions(count: number): string {
  return Array.from({ length: count }, (_, i) => `int f${i}(int a, string b) {
  int local${i} = a + ${i};
  if (a > ${i}) { write("%s %d\\n", b, local${i} * 2 + (a - 1)); }
  return sizeof(b) + local${i};
}`).join("\n");
}

/** Element reads of `list`, counted while `run` uses the counting view of it. */
function countReads<T>(list: T[], run: (counted: T[]) => void): number {
  let reads = 0;
  run(new Proxy(list, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  }));
  return reads;
}

// Each of these is a round trip into WASM for one node.
const NODE_GETTERS = ["parent", "children", "namedChildren"] as const;
const NODE_METHODS = ["child", "descendantsOfType"] as const;
const CURSOR_METHODS = ["gotoFirstChild", "gotoNextSibling", "gotoParent"] as const;
let nodeSteps = 0;
const restorers: Array<() => void> = [];

function countCalls(prototype: object, name: string): void {
  const original = Object.getOwnPropertyDescriptor(prototype, name)!;
  const key = original.get ? "get" : "value";
  const inner = original[key] as (...args: unknown[]) => unknown;
  Object.defineProperty(prototype, name, {
    ...original,
    [key](this: unknown, ...args: unknown[]) {
      nodeSteps++;
      return inner.apply(this, args);
    },
  });
  restorers.push(() => Object.defineProperty(prototype, name, original));
}

function nodeStepsOf(run: () => void): number {
  nodeSteps = 0;
  run();
  return nodeSteps;
}

beforeAll(async () => {
  await initParser();
  for (const name of [...NODE_GETTERS, ...NODE_METHODS]) countCalls(Node.prototype, name);
  for (const name of CURSOR_METHODS) countCalls(TreeCursor.prototype, name);
});

afterAll(() => {
  // The server is one process and so is the test runner: leave no wrapper.
  for (const restore of restorers) restore();
});

describe("node visits from JS", () => {
  const source = manyFunctions(FUNCTIONS);

  test("parse diagnostics of a clean file do not walk it", () => {
    const tree = parse(source);
    expect(tree.rootNode.hasError).toBe(false);
    expect(nodeStepsOf(() => getParseDiagnostics(tree))).toBeLessThan(5);
    tree.delete();
  });

  test("parse diagnostics still find an error deep in a file", () => {
    const tree = parse(source.replace("local200 * 2", "local200 * * 2"));
    expect(getParseDiagnostics(tree).length).toBeGreaterThan(0);
    tree.delete();
  });

  test("a symbol table build steps over the nodes it does not need", () => {
    const tree = parse(source);
    const steps = nodeStepsOf(() => {
      buildSymbolTable(tree, "file:///steps.pike", 1, undefined, source);
    });
    expect(steps).toBeLessThan(tree.rootNode.descendantCount * 0.5);
    tree.delete();
  });

  test("lint rules do not walk the tree once per function", () => {
    const tree = parse(source);
    const table = buildSymbolTable(tree, "file:///lint.pike", 1, undefined, source);
    const steps = nodeStepsOf(() => { runLintRules(tree, table, source); });
    expect(steps).toBeLessThan(tree.rootNode.descendantCount * 0.25);
    tree.delete();
  });
});

/** The nodes that `children` hands to JS, summed over all calls in `run`. */
function childrenRead(run: () => void): number {
  const original = Object.getOwnPropertyDescriptor(Node.prototype, "children")!;
  let read = 0;
  Object.defineProperty(Node.prototype, "children", {
    ...original,
    get(this: Node) {
      const children = original.get!.call(this) as Node["children"];
      read += children.length;
      return children;
    },
  });
  try {
    run();
  } finally {
    Object.defineProperty(Node.prototype, "children", original);
  }
  return read;
}

test("placing a compiler message reads the nodes of its line, not the declarations of the file", () => {
  // Pike stops after some errors, but its warnings have no limit.
  const messages = (count: number): PikeDiagnostic[] => Array.from({ length: count }, (_, i) =>
    ({ line: 6 * i + 2, severity: "warning", message: "Bad type in assignment." }));
  const perMessage = (count: number): number => {
    const source = manyFunctions(count).replaceAll("}\nint f", "}\n\nint f");
    const tree = parse(source);
    const read = childrenRead(() => { mergeDiagnostics([], messages(count), tree, [], source.split("\n")); });
    tree.delete();
    return read / count;
  };
  expect(perMessage(1)).toBeGreaterThan(5);
  expect(perMessage(FUNCTIONS)).toBeLessThan(perMessage(1) * 2);
});

describe("placing the messages of a compile", () => {
  /** The nodes that tree-sitter hands to JS for each message. */
  const readPerMessage = (source: string, messages: PikeDiagnostic[]): number => {
    const tree = parse(source);
    let found = 0;
    const original = Node.prototype.descendantsOfType;
    Node.prototype.descendantsOfType = function (this: Node, ...args) {
      const nodes = original.apply(this, args);
      found += nodes.length;
      return nodes;
    };
    try {
      return (childrenRead(() => { mergeDiagnostics([], messages, tree, [], source.split("\n")); }) + found) / messages.length;
    } finally {
      Node.prototype.descendantsOfType = original;
      tree.delete();
    }
  };
  const warning = (line: number, message: string, types: object = {}): PikeDiagnostic => ({ line, severity: "warning", message, ...types });
  const MIXED = { expected_type: "int", actual_type: "mixed" };

  // Each shape blocked the server for seconds: the place of each message was searched for in all declarations, or in the whole line again.
  test.each<[string, (count: number) => [string, PikeDiagnostic[]]]>([
    ["two calls with two bad arguments in each function", count => [
      `int two(int a, int b) { return a + b; }\n${Array.from({ length: count }, (_, i) => `int f${i}(mixed a, mixed b) {\n  return two(a, b) + two(b, a);\n}\n`).join("")}`,
      Array.from({ length: count }, (_, i) => [1, 2, 1, 2].map(at => warning(3 * i + 3, `Type mismatch in argument ${at} to two.`, MIXED))).flat(),
    ]],
    ["one assignment many times on a line", count => [
      `mixed gx;\nint main() {\n  int x;\n  ${"x = gx; ".repeat(count)}\n  return x;\n}\n`,
      Array.from({ length: count }, () => warning(4, "An expression of type mixed cannot be assigned to a variable of type int.")),
    ]],
    ["many calls of a deprecated function in one array", count => [
      `__deprecated__ int old() { return 1; }\nint main() {\n  array a = ({ ${"old(), ".repeat(count)}});\n  return sizeof(a);\n}\n`,
      Array.from({ length: count }, () => [warning(3, "Calling a deprecated value."), warning(3, "Using deprecated int value.")]).flat(),
    ]],
  ])("%s: a message needs no more nodes when there are more messages", (_name, programOf) => {
    const few = readPerMessage(...programOf(10));
    expect(few).toBeGreaterThan(1);
    expect(readPerMessage(...programOf(100))).toBeLessThan(few * 2);
  });

  test("a compile has a limit, whatever the messages are", () => {
    const names = Array.from({ length: 300 }, (_, i) => `f${i}`);
    const source = `int n = ${names.map(name => `${name}("x")`).join(" + ")};\n`;
    const tree = parse(source);
    const finder = new CandidateFinder(tree, source.split("\n"));
    const placed = names.filter(name => finder.candidates(0, "bad-argument-type", warning(1, `Bad argument 1 to ${name}.`)).length > 0);
    tree.delete();
    // A rule looks at each call, so at more nodes than calls. The first messages have their place, the last do not.
    expect(placed.length).toBeGreaterThan(5);
    expect(placed.length * names.length).toBeLessThan(COMPILE_NODES_MAX);
  });
});

describe("list scans", () => {
  function tableOf(source: string): { table: SymbolTable; tree: ReturnType<typeof parse> } {
    const tree = parse(source);
    return { tree, table: buildSymbolTable(tree, "file:///scan.pike", 1, undefined, source) };
  }

  test("the unused-symbol rule reads each reference once, not once per declaration", () => {
    const source = manyFunctions(FUNCTIONS);
    const { table, tree } = tableOf(source);
    const reads = countReads(table.references, (references) => {
      runLintRules(tree, { ...table, references }, source);
    });
    expect(reads).toBeLessThan(table.references.length * 10);
    tree.delete();
  });

  test("finding the scope of a node after many closed scopes does not visit them", () => {
    const source = `${manyFunctions(FUNCTIONS)}\nint last = f0(1, "x");\n`;
    const { table, tree } = tableOf(source);
    const lastNode = tree.rootNode.descendantForIndex(source.lastIndexOf("f0"))!;
    let found: number | null = null;
    const reads = countReads(table.scopes, (sortedScopes) => {
      const scopeMap = new Map(table.scopes.map((scope) => [scope.id, scope]));
      found = findScopeForNode(lastNode, { sortedScopes, scopeMap } as BuildState);
    });
    expect(table.scopes.find((scope) => scope.id === found)?.kind).toBe("file");
    expect(table.scopes.length).toBeGreaterThan(FUNCTIONS);
    expect(reads).toBeLessThan(100);
    tree.delete();
  });
});

describe("parser", () => {
  test("the cache holds the trees of two 8,000-line files", () => {
    // 200,000 nodes each, as base_server/roxen.pike. Assuming 200 bytes per
    // node evicted the first, so switching between them parsed both each time.
    const source = manyFunctions(800);
    const [first, second] = ["file:///big-a.pike", "file:///big-b.pike"];
    const tree = parse(source, first);
    expect(tree.rootNode.descendantCount).toBeGreaterThan(200_000);
    parse(`${source}\n`, second);
    expect(parse(source, first) === tree).toBe(true);
    deleteTree(first);
    deleteTree(second);
  });

  // Reduced from Pike's own library, where one blank line changed the tree:
  // 7.8/modules/__default.pmod, _Image_JPEG.pmod and Search.pmod/MergeFile.pike.
  test.each([
    "{}protected g.g c;{}\n",
    ";protected e.e g(){}{}\n",
    "private o.e d;{}{}",
  ])("an edited document parses like a freshly opened one: %j", (source) => {
    const uri = "file:///edited.pike";
    const edited = `${source}\n`;
    parse(source, uri);
    const fresh = parse(edited);
    expect(parse(edited, uri).rootNode.toString()).toBe(fresh.rootNode.toString());
    fresh.delete();
    deleteTree(uri);
  });
});
