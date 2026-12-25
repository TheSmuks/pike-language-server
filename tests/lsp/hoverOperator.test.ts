/**
 * Hover on an operator function: `` predef::`-> `` and `` `+ `` (#323).
 *
 * Pike runs the program (8.0.1116 and 8.0.1956 print 5, 3, 7 and 9). The text
 * is that of the bundled index, which comes from Pike's own documentation.
 */

import { afterAll, beforeAll, expect, test } from "bun:test";
import autodoc from "../../server/src/data/predef-autodoc.json";
import { createTestServer, type TestServer } from "./helpers";

const SOURCE = `class A { int x = 5; int \`+(mixed o) { return 9; } }
int main() {
  write("%d\\n", predef::\`->(A(), "x"));
  write("%d\\n", predef::\`+(1, 2));
  write("%d\\n", \`+(3, 4));
  A a = A();
  write("%d\\n", a->\`+(1));
  return 0;
}
`;

let server: TestServer;
let uri: string;
beforeAll(async () => {
  server = await createTestServer();
  uri = server.openDoc("file:///test/hover-operator.pike", SOURCE);
});
afterAll(async () => { await server.teardown(); });

/** The hover at every column of `operator` in the line that contains `code`. */
async function hoversOn(code: string, operator: string): Promise<(string | null)[]> {
  const lines = SOURCE.split("\n");
  const line = lines.findIndex((text) => text.includes(code));
  const start = lines[line].indexOf(code) + code.indexOf(operator);
  const hovers: (string | null)[] = [];
  for (let character = start; character < start + operator.length; character++) {
    const hover = await server.client.sendRequest("textDocument/hover", {
      textDocument: { uri }, position: { line, character },
    }) as { contents: { value: string } } | null;
    hovers.push(hover?.contents.value ?? null);
  }
  return hovers;
}

test.each([
  ["predef::`->(", "`->"],
  ["predef::`+(", "`+"],
  [", `+(3", "`+"],
] as const)("%s describes the operator on each of its characters", async (code, operator) => {
  const hovers = await hoversOn(code, operator);
  expect(hovers).toHaveLength(operator.length);
  for (const hover of hovers) {
    expect(hover).toStartWith(`\`\`\`pike\n${operator}(`);
    expect(hover).toContain(autodoc[operator].markdown);
  }
});

test("an operator of the value's own class is not described as Pike's", async () => {
  expect(await hoversOn("a->`+(1", "`+")).toEqual([null, null]);
});
