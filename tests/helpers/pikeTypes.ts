/** The type `pike` prints for expressions, as a second opinion on the server's own probe. */

import { runPike } from "./liveQuickFixes";

/**
 * The type of each expression where `here` stands in `program`, a statement in
 * a function. The type is the message of an assertion that fails.
 */
export async function pikeTypesOf(program: string, file: string, here: string, expressions: string[]): Promise<string[]> {
  const results = await runPike(expressions.map(expression => ({
    file, source: program.replace(here, () => `_Static_assert(0, sprintf("TYPE %O", typeof(${expression})));`),
  })));
  return results.map(({ messages }, index) => {
    const type = messages.map(({ message }) => /TYPE ([^]*)$/.exec(message)?.[1].trim()).find(found => found);
    if (type === undefined) throw new Error(`pike has no type for ${expressions[index]}: ${JSON.stringify(messages)}`);
    return type;
  });
}
