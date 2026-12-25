/** Paths in a report for a public issue: no home directory, no user's name, no name of a workspace folder. */

import { describe, expect, test } from "bun:test";
import { pathRedactor } from "../../server/src/util/redactPaths";

const redact = pathRedactor({
  folders: ["/home/alice/work/secretproject", "/srv/Acme"], pikeHome: "/home/alice/.pike/pike/8.0.1956", home: "/home/alice", user: "alice",
});

describe("paths in a report", () => {
  test.each([
    ["/home/alice/work/secretproject", "<workspace 1>"],
    ["/home/alice/work/secretproject/modules", "<workspace 1>/modules"],
    ["/srv/Acme/src/acme-core/x.pmod", "<workspace 2>/src/<name>/x.pmod"],
    ["/home/alice/.pike/pike/8.0.1956/lib/modules", "<Pike>/lib/modules"],
    ["/home/alice/.cache/pike-lsp/secretproject-0123456789abcdef", "~/<path>"],
    ["/home/alice", "~/<path>"],
    ["/home/alice2/lib", "<path>"],
    ["/srv/other-client/lib", "<path>"],
    ["C:\\Users\\Alice\\pike.exe", "<path>"],
    ["/usr/local/pike/8.0.1116/lib/modules", "/usr/local/pike/8.0.1116/lib/modules"],
    ["/opt/tools-of-alice/SecretProject/bin/pike", "/opt/<name>/<name>/bin/pike"],
    ["pike", "pike"],
    ["pike-alice", "<name>"],
  ])("%s", (path, shown) => {
    expect(redact(path)).toBe(shown);
  });

  test("a home below /usr is a home, and a short name does not blank out other words", () => {
    const short = pathRedactor({ folders: ["/usr/home/li/pi"], pikeHome: "", home: "/usr/home/li", user: "li" });
    expect(short("/usr/home/li/other")).toBe("~/<path>");
    expect(short("/usr/lib/pike/pi")).toBe("/usr/lib/pike/<name>");
  });
});
