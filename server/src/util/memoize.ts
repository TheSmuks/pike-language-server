/** Ask once for each combination of arguments. The memory lives as long as the function returned. */
export function memoize<A extends readonly (string | boolean)[], R>(ask: (...args: A) => R): (...args: A) => R {
  const answers = new Map<string, R>();
  return (...args) => {
    const key = args.join("\n");
    const known = answers.get(key);
    if (known !== undefined) return known;
    const answer = ask(...args);
    answers.set(key, answer);
    return answer;
  };
}
