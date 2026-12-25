/**
 * Server release version, stamped at build time.
 *
 * build-server.sh, build-standalone.sh, and build-binary.sh each inject
 * __PIKE_LSP_VERSION__ via an esbuild/bun `--define` sourced from
 * .template-version — the canonical release version. Root package.json's
 * `version` is deliberately stale and must never be read for this.
 *
 * Outside a build (bun test, `bun server/src/main.ts` in dev) the define is
 * absent; `typeof` on an undeclared identifier is safe in JS and falls back
 * to "dev" rather than throwing.
 */
declare const __PIKE_LSP_VERSION__: string | undefined;

export const SERVER_VERSION: string =
  typeof __PIKE_LSP_VERSION__ === "string" ? __PIKE_LSP_VERSION__ : "dev";

/**
 * True when a Pike version such as "7.8.866" is older than 8.0, the oldest
 * release the server supports. A version that cannot be read is not called old.
 */
export function isOlderThanPike8(pikeVersion: string): boolean {
  const major = /^(\d+)\./.exec(pikeVersion);
  return major !== null && Number(major[1]) < 8;
}
