/**
 * The builder of server/src/data/c-symbols.json (ADR 0064): how it reads the
 * sources of Pike, and that the committed index has what it found there. The
 * positions below were looked up in the tags v8.0.1116 and v8.0.1956.
 */

import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SourceTree, sourcePosition } from "../../scripts/c-symbols/sources";
import { cSymbols } from "../../server/src/bundledData";
import { loadCSymbol } from "../../server/src/features/cSymbols";

const SOURCES = {
  "src/modules/system/errnos.list": "# numbers\nEPERM\nESTALE\n",
  "src/errors.h": "DECLARE_ERROR(bad_argument, BadArgument,\nDECLARE_ERROR (decode, Decode,\nDECLARE_PURE_ERROR(master_load, MasterLoad, x)\n",
  "src/iterators.cmod": "/*! @class Iterator\n */\nPIKECLASS Iterator\n{\n}\nPIKECLASS array_iterator\n{\n  PIKEFUN int next()\n",
  "src/modules/Gmp/mpz_glue.c": "  /* function(int:object) */\n  ADD_FUNCTION(\"powm\", mpzmod_powm, x, 0);\n  add_integer_constant(\"Indexed\" , Indexed, 0 );\n  return \"powm\";\n",
};

test("the scan finds each way in which the sources declare a name", () => {
  const root = mkdtempSync(join(tmpdir(), "pike-tree-"));
  try {
    for (const [file, text] of Object.entries(SOURCES)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    const tree = new SourceTree(root);
    expect([...tree.files].sort()).toEqual(Object.keys(SOURCES).sort());
    const found = Object.fromEntries(tree.files.map(file => [file, tree.declarations(file).filter(({ by }) => by !== "document").map(({ name, line }) => `${name}:${line}`)]));
    expect(found).toEqual({
      "src/modules/system/errnos.list": ["EPERM:2", "ESTALE:3"],
      "src/errors.h": ["BadArgumentError:1", "DecodeError:2", "MasterLoadError:3"],
      "src/iterators.cmod": ["Iterator:3", "array_iterator:6", "next:8"],
      "src/modules/Gmp/mpz_glue.c": ["powm:2", "Indexed:3"],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a position that Pike gives is read below the last src/", () => {
  expect(sourcePosition("Users/hww3/devel/pike/src/iterators.cmod:497")).toEqual({ path: "src/iterators.cmod", line: 497 });
  expect(sourcePosition("grubba/src/Pike-Dist/src/iterators.cmod:497")).toEqual({ path: "src/iterators.cmod", line: 497 });
  expect(sourcePosition("/usr/lib/modules/Stdio.pmod")).toEqual({ path: null, line: null });
});

test.each([
  ["__builtin.array_iterator", "src/iterators.cmod", 497, 497],
  ["_system.ESTALE", "src/modules/system/errnos.list", 180, 180],
  ["__builtin.BadArgumentError", "src/errors.h", 137, 137],
  ["_Stdio.Fd", "src/modules/_Stdio/file.c", 217, 217],
  ["Gmp.mpz", "src/modules/Gmp/mpz_glue.c", 387, 405],
  ["`[..]", "src/operators.c", expect.any(Number), expect.any(Number)],
])("the index has %s", async (path, file, older, newer) => {
  expect(Object.fromEntries((await loadCSymbol(path))!.positions)).toEqual({ "8.0.1116": { file, line: older }, "8.0.1956": { file, line: newer } });
});

test("of each release, few symbols are without a file or a line", async () => {
  const { versions, symbols } = await cSymbols();
  for (const at of versions.keys()) {
    const places = Object.values(symbols).flatMap(names => Object.values(names).map(([, , ...all]) => all[at])).filter(place => place !== null);
    // 53 and at most 548 when this was written: a rise means that a build path or a macro is not read any more.
    expect(places.length).toBeGreaterThan(6200);
    expect(places.filter(place => (place as unknown[]).length === 0).length).toBeLessThanOrEqual(60);
    expect(places.filter(place => (place as unknown[]).length === 1).length).toBeLessThanOrEqual(600);
  }
});
