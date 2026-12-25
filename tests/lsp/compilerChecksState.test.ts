/** The status bar says why the file in view has no compiler errors (#281, ADR 0050). */

import { afterEach, describe, expect, test } from "bun:test";
import {
  compilerChecksNote, onCompilerChecksChange, onServerState, resetCompilerChecks, setCompilerChecks,
} from "../../client/compilerChecksState";

const ROXEN = "file:///work/module.pike";
const PLAIN = "file:///work/plain.pike";

afterEach(resetCompilerChecks);

describe("compiler checks in the status bar", () => {
  test("the note is about the active document only", () => {
    setCompilerChecks({ uri: ROXEN, off: true });
    expect(compilerChecksNote(true, ROXEN)).toBe(" (Roxen file: compiler checks off)");
    expect(compilerChecksNote(true, PLAIN)).toBe("");
    expect(compilerChecksNote(true, undefined)).toBe("");
  });

  test("it goes when the server compiles the file again, and with the server", () => {
    setCompilerChecks({ uri: ROXEN, off: true });
    setCompilerChecks({ uri: ROXEN, off: false });
    expect(compilerChecksNote(true, ROXEN)).toBe("");
    setCompilerChecks({ uri: ROXEN, off: true });
    resetCompilerChecks();
    expect(compilerChecksNote(true, ROXEN)).toBe("");
  });

  test("a server that starts or stops takes the notes of the old one with it, also after a crash", () => {
    for (const running of [false, true]) {
      setCompilerChecks({ uri: ROXEN, off: true });
      onServerState(running);
      expect(compilerChecksNote(true, ROXEN) === "").toBe(!running);
    }
  });

  test("in an untrusted workspace nothing is compiled, so that is the reason given", () => {
    setCompilerChecks({ uri: ROXEN, off: true });
    expect(compilerChecksNote(false, ROXEN)).toBe(" (compiler checks off: workspace not trusted)");
  });

  test("every change redraws", () => {
    let redraws = 0;
    const dispose = onCompilerChecksChange(() => { redraws++; });
    setCompilerChecks({ uri: ROXEN, off: true });
    setCompilerChecks({ uri: ROXEN, off: false });
    dispose();
    setCompilerChecks({ uri: ROXEN, off: true });
    expect(redraws).toBe(2);
  });
});
