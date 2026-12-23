/**
 * Tests for scripts/check-published.ts, the release step that fails when a
 * registry does not offer the released version. The answers below have the shape
 * the two registries return; nothing here touches the network.
 */

import { describe, expect, test } from "bun:test";
import { offeredVersion, waitUntilOffered } from "../../scripts/check-published";

const marketplace = (version: string) => ({ results: [{ extensions: [{ versions: [{ version }] }] }] });
const npm = (latest: string) => ({ "dist-tags": { latest } });
const noPause = async () => {};

describe("check-published", () => {
  test("passes when the registry offers the release", async () => {
    expect(await waitUntilOffered("marketplace", "0.10.0", 1, async () => marketplace("0.10.0"), noPause)).toBeNull();
    expect(await waitUntilOffered("npm", "0.10.0", 1, async () => npm("0.10.0"), noPause)).toBeNull();
  });

  test("fails when the registry stayed on an older version, as npm did for v0.10.0", async () => {
    expect(await waitUntilOffered("npm", "0.10.0", 2, async () => npm("0.8.65"), noPause))
      .toBe("npm offers 0.8.65, not 0.10.0");
  });

  test("fails when the release is lower than the version already offered", async () => {
    expect(await waitUntilOffered("marketplace", "0.9.9", 1, async () => marketplace("0.10.0"), noPause))
      .toBe("marketplace offers 0.10.0, not 0.9.9");
  });

  test("waits for a slow registry and survives a failed request", async () => {
    const answers = [
      async () => { throw new Error("HTTP 503"); },
      async () => marketplace("0.9.3"),
      async () => marketplace("0.10.0"),
    ];
    let asked = 0;
    expect(await waitUntilOffered("marketplace", "0.10.0", 5, () => answers[asked++](), noPause)).toBeNull();
    expect(asked).toBe(3);
  });

  test("an empty answer is a failure, not a pass", async () => {
    expect(() => offeredVersion("marketplace", { results: [{ extensions: [] }] })).toThrow("without a version");
    expect(await waitUntilOffered("npm", "0.10.0", 1, async () => ({}), noPause)).toContain("could not be read");
  });
});
