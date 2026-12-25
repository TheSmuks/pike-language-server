/**
 * The reader of settings: what it accepts, what it changes, what it refuses.
 * tests/lsp/settings.test.ts shows that each value is used.
 */

import { describe, test, expect } from "bun:test";
import { DEFAULT_SETTINGS, DEFAULT_START_OPTIONS, SETTING_RULES, ownSettings, readSettings, type Settings } from "../../server/src/settings";
import { defaultResourceConfig, resolveAutoMode } from "../../server/src/features/resourceConfiguration";

const valuesOf = (source: unknown): Partial<Settings> => readSettings(source, "initializationOptions").values;
const problemsOf = (source: unknown): string[] => readSettings(source, "initializationOptions").problems;

describe("reading settings", () => {
  test("nothing said is nothing read, so the source below counts", () => {
    for (const source of [undefined, null, {}, [], "off", { pike: null }, { pike: {} }, { diagnosticMode: null }]) {
      expect(readSettings(source, "settings")).toEqual({ values: {}, startOptions: {}, problems: [] });
    }
  });

  test("an option, a nested setting and a setting with dots are the same", () => {
    const sources = [
      { workerNiceValue: 7 },
      { pike: { languageServer: { worker: { niceValue: 7 } } } },
      { "pike.languageServer.worker.niceValue": 7 },
      { languageServer: { "worker.niceValue": 7 } },
      { pike: { languageServer: { workerNiceValue: 7 } } },
    ];
    for (const source of sources) {
      expect(readSettings(source, "settings")).toEqual({ values: { workerNiceValue: 7 }, startOptions: {}, problems: [] });
    }
  });

  const numbers = Object.entries(SETTING_RULES).flatMap(([option, rule]) => rule.type === "number" ? [{ option, rule }] : []);
  test.each(numbers)("$option stays in its range", ({ option, rule }) => {
    expect(valuesOf({ [option]: rule.min - 1 })).toEqual({ [option]: rule.min });
    expect(valuesOf({ [option]: rule.max + 1 })).toEqual({ [option]: rule.max });
    expect(problemsOf({ [option]: rule.max + 1 })).toHaveLength(1);
    for (const inRange of [rule.min, rule.default, rule.max]) {
      expect(readSettings({ [option]: inRange }, "settings")).toEqual({ values: { [option]: inRange }, startOptions: {}, problems: [] });
    }
  });

  test("a wrong type or word is refused, for every setting", () => {
    for (const [option, rule] of Object.entries(SETTING_RULES)) {
      const wrong = rule.type === "string" ? [1, {}, ...(rule.accepted ? ["other", ""] : [])]
        : rule.type === "array" ? ["a", 1, {}] : rule.type === "object" ? ["a", 1, []] : ["1", [], {}, ...(rule.type === "number" ? [true, NaN, Infinity] : [1])];
      for (const value of wrong) {
        expect(valuesOf({ [option]: value })).toEqual({});
        expect(problemsOf({ [option]: value })).toEqual([expect.stringContaining(`"${option}"`)]);
      }
    }
  });

  test("the strings of a list count, whatever else is in it", () => {
    const read = readSettings({ indexIgnoreGlobs: ["valid", 123, null] }, "settings");
    expect(read.values).toEqual({ indexIgnoreGlobs: ["valid"] });
    expect(read.problems).toHaveLength(1);
  });

  test("trust: a wrong value restricts, and only the start can say it", () => {
    expect(readSettings({}, "initializationOptions").startOptions.trust ?? DEFAULT_START_OPTIONS.trust).toBe("full");
    for (const wrong of ["syntaxonly", "Full", false, 0, "", [], {}]) {
      expect(readSettings({ trust: wrong }, "initializationOptions").startOptions).toEqual({ trust: "syntaxOnly" });
    }
    const late = readSettings({ trust: "syntaxOnly" }, "settings");
    expect(late.startOptions).toEqual({});
    expect(late.problems).toHaveLength(1);
  });

  test("a client that sends something else entirely gets a bounded answer", () => {
    const foreign = Object.fromEntries(Array.from({ length: 500 }, (_, index) => [`other${index}`, index]));
    expect(problemsOf(foreign)).toHaveLength(20);
    expect(problemsOf({ a: { b: { c: { d: { e: { f: 1 } } } } } })).toEqual([expect.stringContaining('"a.b.c.d"')]);
  });

  test("of pushed settings only the server's own part counts", () => {
    expect(ownSettings({ python: { a: 1 }, pike: { roxen: { mode: "on" } } })).toEqual({ pike: { roxen: { mode: "on" } } });
    expect(ownSettings({ "pike.roxen.mode": "on", "java.home": "x" })).toEqual({ "pike.roxen.mode": "on" });
    expect(ownSettings({ diagnosticMode: "off" })).toEqual({ diagnosticMode: "off" });
    for (const nothing of [undefined, null, [], "x", {}, { python: { a: 1 } }]) expect(ownSettings(nothing)).toBeNull();
  });
});

describe("the limits for indexing and memory", () => {
  test("start at the defaults of the settings, in an object of their own", () => {
    const config = defaultResourceConfig();
    expect(config.indexing.mode).toBe(DEFAULT_SETTINGS.indexingMode);
    expect(config.memory.budgetMb).toBe(DEFAULT_SETTINGS.memoryBudgetMb);
    config.indexing.ignoreGlobs.push("changed");
    expect(defaultResourceConfig().indexing.ignoreGlobs).toEqual([]);
  });

  test("recovery lies below demotion (hysteresis)", () => {
    const { memory } = defaultResourceConfig();
    expect(memory.recoveryThresholdFraction).toBeLessThan(memory.demotionThresholdFraction);
  });
});

describe("T045: indexing mode resolution (US2)", () => {
  test("resolveAutoMode: auto under limit resolves to full", () => {
    expect(resolveAutoMode("auto", 100, 500)).toBe("full");
  });

  test("resolveAutoMode: auto at limit resolves to full (inclusive)", () => {
    expect(resolveAutoMode("auto", 500, 500)).toBe("full");
  });

  test("resolveAutoMode: auto over limit falls back to openFiles", () => {
    expect(resolveAutoMode("auto", 501, 500)).toBe("openFiles");
  });

  test("resolveAutoMode: auto with zero files resolves to full", () => {
    expect(resolveAutoMode("auto", 0, 500)).toBe("full");
  });

  test("resolveAutoMode: auto with fullScanFileLimit 0 always falls back to openFiles", () => {
    expect(resolveAutoMode("auto", 1, 0)).toBe("openFiles");
    expect(resolveAutoMode("auto", 0, 0)).toBe("full");
  });

  test("resolveAutoMode: full passes through unchanged", () => {
    expect(resolveAutoMode("full", 999_999, 500)).toBe("full");
  });

  test("resolveAutoMode: openFiles passes through unchanged", () => {
    expect(resolveAutoMode("openFiles", 0, 500)).toBe("openFiles");
  });
});
