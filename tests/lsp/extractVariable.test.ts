/**
 * Extract to variable: what is offered, what is declined, and why (#277).
 *
 * Each case marks the selection with «…». An offered edit is compiled by `pike`
 * and run: it must compile without errors and print what the original printed.
 * For a declined case the reason is proved the same way, on the edit a simple
 * extraction would make: `naive` is that program, and Pike must reject it or
 * print something else. Without `pike` only the edits themselves are checked.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import type { CodeAction } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { createTestServer, type TestServer } from "./helpers";
import { applyAction, runPike } from "../helpers/liveQuickFixes";
import { pikeAvailable } from "../helpers/pikeAvailable";

/** Two of the simple extractions never end, and are stopped after two seconds. */
const CASE_TIMEOUT_MS = 20_000;

let server: TestServer;
let opened = 0;

beforeAll(async () => { server = await createTestServer(); });
afterAll(async () => { await server.teardown(); });

/** Ask for the action on the marked selection; the edited text, or null when declined. */
async function extract(marked: string): Promise<{ source: string; result: string | null }> {
  const start = marked.indexOf("«");
  const end = marked.indexOf("»") - 1;
  if (start < 0 || end < start) throw new Error("the case marks no selection");
  const source = marked.replace("«", "").replace("»", "");
  const uri = server.openDoc(`file:///extract/case${++opened}.pike`, source);
  const document = TextDocument.create(uri, "pike", 1, source);
  const actions = await server.client.sendRequest("textDocument/codeAction", {
    textDocument: { uri },
    range: { start: document.positionAt(start), end: document.positionAt(end) },
    context: { diagnostics: [], only: ["refactor.extract"] },
  }) as CodeAction[];
  return { source, result: actions.length > 0 ? applyAction(uri, source, actions[0]) : null };
}

/** Same output, no new error. */
async function sameProgram(before: string, after: string): Promise<boolean> {
  const [first, second] = await runPike([before, after].map(source => ({ source, run: true, secondsMax: 2 })));
  const errors = [first, second].map(r => r.messages.filter(m => m.severity === "error"));
  expect(errors[0], `the case itself must compile:\n${before}`).toEqual([]);
  return errors[1].length === 0 && first.output !== undefined && first.output === second.output;
}

const OFFERED: Record<string, { marked: string; result: string }> = {
  "a call that spans lines": {
    marked: `int main() {\n  int a = 1, b = 2;\n  write("%d", max(a,\n    «b + 1»));\n  return 0;\n}\n`,
    result: `int main() {\n  int a = 1, b = 2;\n  mixed extracted = b + 1;\n  write("%d", max(a,\n    extracted));\n  return 0;\n}\n`,
  },
  "a one-line function": {
    marked: `int add(int a, int b) { return «a + b»; }\nint main() { write("%d", add(1, 2)); return 0; }\n`,
    result: `int add(int a, int b) { mixed extracted = a + b; return extracted; }\nint main() { write("%d", add(1, 2)); return 0; }\n`,
  },
  "a body without braces, before an else": {
    marked: `int main() {\n  int a = 1;\n  if (a)\n    write("%d", «a + 1»);\n  else\n    write("no");\n  return 0;\n}\n`,
    result: `int main() {\n  int a = 1;\n  if (a) {\n    mixed extracted = a + 1;\n    write("%d", extracted);\n  }\n  else\n    write("no");\n  return 0;\n}\n`,
  },
  "an else body on one line": {
    marked: `int main() {\n  int a;\n  if (a) write("yes"); else write("%d", «a + 1»);\n  return 0;\n}\n`,
    result: `int main() {\n  int a;\n  if (a) write("yes"); else { mixed extracted = a + 1; write("%d", extracted); }\n  return 0;\n}\n`,
  },
  "the condition of an else if": {
    marked: `int main() {\n  int a = 1;\n  if (a > 5) write("5");\n  else if («a + 1» > 1) write("1");\n  return 0;\n}\n`,
    result: `int main() {\n  int a = 1;\n  if (a > 5) write("5");\n  else { mixed extracted = a + 1; if (extracted > 1) write("1"); }\n  return 0;\n}\n`,
  },
  "the body of a loop": {
    marked: `int main() {\n  foreach (({ 1, 2 }), int i)\n    write("%d", «i * 2»);\n  return 0;\n}\n`,
    result: `int main() {\n  foreach (({ 1, 2 }), int i) {\n    mixed extracted = i * 2;\n    write("%d", extracted);\n  }\n  return 0;\n}\n`,
  },
  "the list of a foreach": {
    marked: `array(int) list() { return ({ 1, 2 }); }\nint main() {\n  foreach («list()», int i) write("%d", i);\n  return 0;\n}\n`,
    result: `array(int) list() { return ({ 1, 2 }); }\nint main() {\n  array(int) listResult = list();\n  foreach (listResult, int i) write("%d", i);\n  return 0;\n}\n`,
  },
  "an object, with its class as type": {
    marked: `class Dog { string name() { return "rex"; } }\nint main() {\n  write(«Dog()»->name());\n  return 0;\n}\n`,
    result: `class Dog { string name() { return "rex"; } }\nint main() {\n  Dog DogResult = Dog();\n  write(DogResult->name());\n  return 0;\n}\n`,
  },
  "a selection with white space around it, and a name in use": {
    marked: `int main() {\n  int extracted = 1;\n  write("%d", max(« extracted + 1 », 0));\n  return 0;\n}\n`,
    result: `int main() {\n  int extracted = 1;\n  mixed extracted2 = extracted + 1;\n  write("%d", max( extracted2 , 0));\n  return 0;\n}\n`,
  },
  "zero, which fits any type": {
    marked: `int main() {\n  string s = «0»;\n  write("%O", s);\n  return 0;\n}\n`,
    result: `int main() {\n  mixed extracted = 0;\n  string s = extracted;\n  write("%O", s);\n  return 0;\n}\n`,
  },
  "a statement in a lambda": {
    marked: `int main() {\n  write("%O", map(({ 1 }), lambda(int i) { return «i + 1»; }));\n  return 0;\n}\n`,
    result: `int main() {\n  write("%O", map(({ 1 }), lambda(int i) { mixed extracted = i + 1; return extracted; }));\n  return 0;\n}\n`,
  },
  "a member collected from an array": {
    marked: `class C { string n = "ab"; }\nint main() {\n  array(C) all = ({ C() });\n  write("%d", sizeof(«all->n»));\n  return 0;\n}\n`,
    result: `class C { string n = "ab"; }\nint main() {\n  array(C) all = ({ C() });\n  mixed n2 = all->n;\n  write("%d", sizeof(n2));\n  return 0;\n}\n`,
  },
  "a call with variants of different types": {
    marked: `variant int f(int x) { return x; }\nvariant string f(string s) { return s; }\nint main() {\n  string s = «f("a")» + "";\n  write(s);\n  return 0;\n}\n`,
    result: `variant int f(int x) { return x; }\nvariant string f(string s) { return s; }\nint main() {\n  mixed fResult = f("a");\n  string s = fResult + "";\n  write(s);\n  return 0;\n}\n`,
  },
  "a type that cannot begin a declaration": {
    marked: `class F { }\nF|string f() { return "a"; }\nint main() {\n  write("%O", «f()»);\n  return 0;\n}\n`,
    result: `class F { }\nF|string f() { return "a"; }\nint main() {\n  mixed fResult = f();\n  write("%O", fResult);\n  return 0;\n}\n`,
  },
  "a builtin whose first declaration has another type": {
    marked: `int main() {\n  string home = «getenv("NOT_SET")»;\n  write("%O", home);\n  return 0;\n}\n`,
    result: `int main() {\n  mixed getenvResult = getenv("NOT_SET");\n  string home = getenvResult;\n  write("%O", home);\n  return 0;\n}\n`,
  },
  "an object of a class reached through a variable": {
    marked: `class A { class B { int n = 7; } }\nint main() {\n  A a = A();\n  write("%d", «a.B()»->n);\n  return 0;\n}\n`,
    result: `class A { class B { int n = 7; } }\nint main() {\n  A a = A();\n  mixed BResult = a.B();\n  write("%d", BResult->n);\n  return 0;\n}\n`,
  },
  "an element of the rest arguments": {
    marked: `string first(array(string) ... words) { return «words[0]»[0]; }\nint main() { write(first(({ "a" }))); return 0; }\n`,
    result: `string first(array(string) ... words) { mixed extracted = words[0]; return extracted[0]; }\nint main() { write(first(({ "a" }))); return 0; }\n`,
  },
  "an element of an array or a string": {
    marked: `string f(array(string)|string s) {\n  int n = arrayp(s) ? 0 : max(0, 1);\n  int c = «s[0]»;\n  return sprintf("%d %d", n, c);\n}\nint main() { write(f("a")); return 0; }\n`,
    result: `string f(array(string)|string s) {\n  int n = arrayp(s) ? 0 : max(0, 1);\n  mixed extracted = s[0];\n  int c = extracted;\n  return sprintf("%d %d", n, c);\n}\nint main() { write(f("a")); return 0; }\n`,
  },
  "an assignment from a call": {
    marked: `string make(string k) { return k + k; }\nint main() {\n  mapping cache = ([]);\n  cache["a"] = «make("a")»;\n  write(cache["a"]);\n  return 0;\n}\n`,
    result: `string make(string k) { return k + k; }\nint main() {\n  mapping cache = ([]);\n  string makeResult = make("a");\n  cache["a"] = makeResult;\n  write(cache["a"]);\n  return 0;\n}\n`,
  },
};

const DECLINED: Record<string, { marked: string; naive: string | null }> = {
  "the condition of a while": {
    marked: `int main() {\n  int a = 1, b = 2;\n  while («a + b» < 10) a++;\n  write("%d", a);\n  return 0;\n}\n`,
    naive: `int main() {\n  int a = 1, b = 2;\n  mixed e = a + b;\n  while (e < 10) a++;\n  write("%d", a);\n  return 0;\n}\n`,
  },
  "the condition of a do while": {
    marked: `int main() {\n  int a = 1;\n  do a++; while («a * 2» < 10);\n  write("%d", a);\n  return 0;\n}\n`,
    naive: `int main() {\n  int a = 1;\n  mixed e = a * 2;\n  do a++; while (e < 10);\n  write("%d", a);\n  return 0;\n}\n`,
  },
  "the increment of a for": {
    marked: `int main() {\n  for (int i = 1; i < 9; i += «i + 1») write("%d", i);\n  return 0;\n}\n`,
    naive: `int main() {\n  mixed e = i + 1;\n  for (int i = 1; i < 9; i += e) write("%d", i);\n  return 0;\n}\n`,
  },
  "the right side of &&": {
    marked: `int main() {\n  array a = 0;\n  if (a && «a[0]») write("x");\n  return 0;\n}\n`,
    naive: `int main() {\n  array a = 0;\n  mixed e = a[0];\n  if (a && e) write("x");\n  return 0;\n}\n`,
  },
  "deeper inside the right side of ||": {
    marked: `int f() { write("f"); return 1; }\nint main() {\n  int a = 1;\n  if (a || max(«f()», 1)) write("x");\n  return 0;\n}\n`,
    naive: `int f() { write("f"); return 1; }\nint main() {\n  int a = 1;\n  mixed e = f();\n  if (a || max(e, 1)) write("x");\n  return 0;\n}\n`,
  },
  "a branch of ?:": {
    marked: `int f() { write("f"); return 1; }\nint main() {\n  int a;\n  int r = a ? «f()» : 2;\n  write("%d", r);\n  return 0;\n}\n`,
    naive: `int f() { write("f"); return 1; }\nint main() {\n  int a;\n  mixed e = f();\n  int r = a ? e : 2;\n  write("%d", r);\n  return 0;\n}\n`,
  },
  "an initializer that uses its neighbour": {
    marked: `int main() {\n  int x = 1, y = «x + 1»;\n  write("%d", y);\n  return 0;\n}\n`,
    naive: `int main() {\n  mixed e = x + 1;\n  int x = 1, y = e;\n  write("%d", y);\n  return 0;\n}\n`,
  },
  "a class-level initializer": {
    marked: `int x = «1 + 2»;\nint main() { write("%d", x); return 0; }\n`,
    // It would compile as another member, but the action declares locals.
    naive: null,
  },
  "a list of arguments": {
    marked: `int main() {\n  write(«"%d", 1»);\n  return 0;\n}\n`,
    naive: `int main() {\n  mixed e = ("%d", 1);\n  write(e);\n  return 0;\n}\n`,
  },
  "a call that returns nothing": {
    marked: `void g() { write("g"); }\nint main() {\n  «g()»;\n  return 0;\n}\n`,
    naive: `void g() { write("g"); }\nint main() {\n  mixed e = g();\n  e;\n  return 0;\n}\n`,
  },
  "a builtin that returns nothing": {
    marked: `int main() {\n  object o = class { }();\n  «destruct(o)»;\n  return 0;\n}\n`,
    naive: `int main() {\n  object o = class { }();\n  mixed e = destruct(o);\n  e;\n  return 0;\n}\n`,
  },
  "the zero of a void function": {
    marked: `void f() { return «0»; }\nint main() { f(); return 0; }\n`,
    naive: `void f() { mixed e = 0; return e; }\nint main() { f(); return 0; }\n`,
  },
  "a returned call that returns nothing": {
    marked: `void g() { write("g"); }\nint main() {\n  return «g()»;\n}\n`,
    naive: `void g() { write("g"); }\nint main() {\n  mixed e = g();\n  return e;\n}\n`,
  },
  "a string written through its index": {
    marked: `class C { string s = "ab"; }\nint main() {\n  C c = C();\n  «c->s»[0] = 'x';\n  write(c->s);\n  return 0;\n}\n`,
    naive: `class C { string s = "ab"; }\nint main() {\n  C c = C();\n  mixed e = c->s;\n  e[0] = 'x';\n  write(c->s);\n  return 0;\n}\n`,
  },
  "a call behind another call": {
    marked: `int say(string s) { write(s); return 1; }\nint main() {\n  return say("a") + «say("b")» - 2;\n}\n`,
    naive: `int say(string s) { write(s); return 1; }\nint main() {\n  mixed e = say("b");\n  return say("a") + e - 2;\n}\n`,
  },
  "a call that changes what is read before it": {
    marked: `int total = 1;\nint next() { return total = 5; }\nint main() {\n  write("%d", total + «next()»);\n  return 0;\n}\n`,
    naive: `int total = 1;\nint next() { return total = 5; }\nint main() {\n  mixed e = next();\n  write("%d", total + e);\n  return 0;\n}\n`,
  },
  "a read behind a call that changes it": {
    marked: `int total = 1;\nint next() { return total = 5; }\nint main() {\n  write("%d %d", next(), «total * 2»);\n  return 0;\n}\n`,
    naive: `int total = 1;\nint next() { return total = 5; }\nint main() {\n  mixed e = total * 2;\n  write("%d %d", next(), e);\n  return 0;\n}\n`,
  },
  "an argument spread over the parameters": {
    marked: `int main() {\n  array a = ({ "%d", 1 });\n  write(«@a»);\n  return 0;\n}\n`,
    naive: `int main() {\n  array a = ({ "%d", 1 });\n  mixed e = @a;\n  write(e);\n  return 0;\n}\n`,
  },
  "an argument mapped over an array": {
    marked: `int main() {\n  array a = ({ "a", "bc" });\n  write("%O", strlen(«a[*]»));\n  return 0;\n}\n`,
    naive: `int main() {\n  array a = ({ "a", "bc" });\n  mixed e = a[*];\n  write("%O", strlen(e));\n  return 0;\n}\n`,
  },
  "an argument beside a constant array that is mapped": {
    marked: `constant A = "ab";\nint main() {\n  constant B = A + "c";\n  write("%O", sprintf(«"%c"», ((array(int)) B)[*]));\n  return 0;\n}\n`,
    naive: `constant A = "ab";\nint main() {\n  constant B = A + "c";\n  string e = "%c";\n  write("%O", sprintf(e, ((array(int)) B)[*]));\n  return 0;\n}\n`,
  },
  "a body that ends behind an #endif": {
    marked: `int main() {\n  int a = 1;\n  if (a > 5) {\n    write("5");\n#ifdef NOT_DEFINED\n  } else if («a + 1» > 1) {\n    write("1");\n#endif\n  }\n  return 0;\n}\n`,
    naive: `int main() {\n  int a = 1;\n  if (a > 5) {\n    write("5");\n#ifdef NOT_DEFINED\n  } else { mixed e = a + 1; if (e > 1) {\n    write("1");\n#endif\n  } }\n  return 0;\n}\n`,
  },
  "an expression inside catch": {
    marked: `int main() {\n  int zero;\n  mixed err = catch(1 / «10 / zero»);\n  write(err ? "caught" : "fine");\n  return 0;\n}\n`,
    naive: `int main() {\n  int zero;\n  mixed e = 10 / zero;\n  mixed err = catch(1 / e);\n  write(err ? "caught" : "fine");\n  return 0;\n}\n`,
  },
  "a macro's argument": {
    marked: `#define TWICE(x) ((x) + (x))\nint f() { write("f"); return 1; }\nint main() {\n  return TWICE(«f()») - 2;\n}\n`,
    naive: `#define TWICE(x) ((x) + (x))\nint f() { write("f"); return 1; }\nint main() {\n  mixed e = f();\n  return TWICE(e) - 2;\n}\n`,
  },
  "a case label": {
    marked: `int main() {\n  switch (3) { case «1 + 2»: write("3"); }\n  return 0;\n}\n`,
    naive: `int main() {\n  mixed e = 1 + 2;\n  switch (3) { case e: write("3"); }\n  return 0;\n}\n`,
  },
  "one branch of an #if": {
    marked: `int main() {\n  write("%d",\n#ifdef NOT_DEFINED\n    missing()\n#else\n    «1 + 1»\n#endif\n  );\n  return 0;\n}\n`,
    naive: `int main() {\n  write("%d",\n#ifdef NOT_DEFINED\n    missing()\n#else\n    mixed e = 1 + 1; e\n#endif\n  );\n  return 0;\n}\n`,
  },
  "part of an expression that is no node of its own": {
    marked: `int main() {\n  int a = 9, b = 2;\n  write("%d", a - «b + 1»);\n  return 0;\n}\n`,
    naive: `int main() {\n  int a = 9, b = 2;\n  mixed e = b + 1;\n  write("%d", a - e);\n  return 0;\n}\n`,
  },
  "a declaration": {
    marked: `int main() {\n  «int x = 1»;\n  write("%d", x);\n  return 0;\n}\n`,
    naive: `int main() {\n  mixed e = int x = 1;\n  e;\n  write("%d", x);\n  return 0;\n}\n`,
  },
  "an assignment": {
    marked: `int main() {\n  int a;\n  write("%d %d", a, «a = 3»);\n  return 0;\n}\n`,
    naive: `int main() {\n  int a;\n  mixed e = a = 3;\n  write("%d %d", a, e);\n  return 0;\n}\n`,
  },
};

describe("extract to variable is offered", () => {
  for (const [name, { marked, result: expected }] of Object.entries(OFFERED)) {
    test.concurrent(`for ${name}`, async () => {
      const { source, result } = await extract(marked);
      expect(result).toBe(expected);
      if (pikeAvailable) expect(await sameProgram(source, result!)).toBe(true);
    }, CASE_TIMEOUT_MS);
  }
});

describe("extract to variable is declined", () => {
  for (const [name, { marked, naive }] of Object.entries(DECLINED)) {
    test.concurrent(`for ${name}`, async () => {
      const { source, result } = await extract(marked);
      if (pikeAvailable && naive !== null) {
        expect(await sameProgram(source, naive), "the simple extraction must be wrong, or declining is").toBe(false);
      }
      expect(result).toBeNull();
    }, CASE_TIMEOUT_MS);
  }
});
