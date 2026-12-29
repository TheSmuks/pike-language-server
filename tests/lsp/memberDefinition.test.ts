/**
 * Click each use on a fresh server (#310). Pike 8.0.1116 and 8.0.1956
 * print 0 0 3 1 0 0 42, then 0 0 6 5 0, then 0 7 for main.pike.
 * Both reject Shadow.hidden with "Index 'hidden' not present in module Shadow".
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { clicksWhileIndexing, coldClick, writeProject } from "../helpers/definitionClicks";

const files = {
  "base.pike": "class Base {\n  private int hidden = 4;\n  protected int guarded = 5;\n  int shown = 6;\n  int code = 9;\n}\n",
  "guard.h": "private int inside = 7;\n",
  "Shadow.pmod": "private int hidden = 8;\nint shown = 9;\nint get() { return hidden; }\n",
  "path.pike": "int main() {\n  write(\"%O %O\\n\", Shadow.hidden, Shadow.shown);\n  return 0;\n}\n",
  "main.pike": String.raw`inherit "base.pike";
class A {
#include "guard.h"
  private int hid = 1;
  protected int prot = 2;
  int pub = 3;
  int get() { return hid; }
  int from_header() { return inside; }
  mixed self() { return this->hid; }
}
class Child {
  inherit Base;
  private int code = 8;
  int read_guard() { return guarded; }
}
int read(A arg) { return arg->hid; }
mixed dynamic(mixed other) { return other->hid; }
int main() {
  A a = A();
  Base base = Base();
  Child child = Child();
  write("%O %O %O %O %O %O %O\n", a->hid, a->prot, a->pub, a->get(), a->self(), read(a), dynamic(([ "hid": 42 ])));
  write("%O %O %O %O %O\n", base->hidden, child->guarded, child->shown, child->read_guard(), child->code);
  write("%O %O\n", a->inside, a->from_header());
  return 0;
}
`,
};

describe("Go to Definition respects member visibility (#310)", () => {
  let root: string;
  beforeAll(() => { root = writeProject(files); });

  test.each([
    ["a->hid", "hid"],
    ["a->prot", "prot"],
    ["this->hid", "hid"],
    ["arg->hid", "hid"],
    ["other->hid", "hid"],
    ["base->hidden", "hidden"],
  ])("%s has no definition", async (marker, name) => {
    expect(await coldClick(root, "main.pike", marker, name)).toBeNull();
  });

  test("a private module member has no definition", async () => {
    expect(await coldClick(root, "path.pike", "Shadow.hidden", "hidden")).toBeNull();
  });

  test.each([
    ["a->inside", "inside"],
    ["child->guarded", "guarded"],
    ["child->code", "code"],
  ])("%s stays hidden as indexing copies declarations", async (marker, name) => {
    expect(await clicksWhileIndexing(root, "main.pike", marker, name)).toEqual([null]);
  });

  test.each([
    ["a->pub", "pub", "main.pike: int pub = 3;"],
    ["return hid", "hid", "main.pike: private int hid = 1;"],
    ["child->shown", "shown", "base.pike: int shown = 6;"],
    ["return guarded", "guarded", "base.pike: protected int guarded = 5;"],
    ["return inside", "inside", "guard.h: private int inside = 7;"],
  ])("%s still resolves", async (marker, name, expected) => {
    expect(await coldClick(root, "main.pike", marker, name)).toBe(expected);
  });
});
