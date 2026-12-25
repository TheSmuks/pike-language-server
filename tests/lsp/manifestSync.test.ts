/**
 * Guards against the two-manifest drift that broke config and grammar wiring.
 *
 * `contributes` is authored once in extension.package.json (the VSIX manifest)
 * and mirrored into package.json (the dev/F5 manifest) by scripts/sync-manifest.ts,
 * with the grammar and language-configuration paths rewritten to the client/
 * dev layout. If someone edits one manifest without the other, this test fails
 * and points them at the sync command.
 */
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { computeSyncedDevManifest, EXTENSION_MANIFEST_PATH, isManifestInSync } from "../../scripts/sync-manifest";
import { CLIENT_ONLY_SETTINGS, DEFAULT_SETTINGS, SETTING_RULES, START_OPTION_RULES } from "../../server/src/settings";
import { staleSettingsPage } from "../../scripts/settings-table";

describe("extension manifest sync", () => {
  test("package.json contributes stays in sync with extension.package.json", () => {
    if (!isManifestInSync()) {
      // Surface a precise, actionable failure rather than a bare boolean.
      throw new Error(
        "package.json is out of sync with extension.package.json. " +
          "Edit contributes in extension.package.json, then run: bun run scripts/sync-manifest.ts",
      );
    }
    expect(isManifestInSync()).toBe(true);
  });

  test("the indexing modes name the limit the server applies", () => {
    const manifest = JSON.parse(readFileSync(EXTENSION_MANIFEST_PATH, "utf8"));
    const mode = manifest.contributes.configuration
      .properties["pike.languageServer.indexing.mode"];
    const limit = `${DEFAULT_SETTINGS.indexFullScanFileLimit} files`;
    for (const name of ["full", "auto"]) {
      expect(mode.enumDescriptions[mode.enum.indexOf(name)]).toContain(limit);
    }
  });

  test("dev manifest keeps client/ layout paths, not VSIX paths", () => {
    const { next } = computeSyncedDevManifest();
    const dev = JSON.parse(next);
    expect(dev.contributes.grammars[0].path).toBe("./client/syntaxes/pike.tmLanguage.json");
    expect(dev.contributes.languages[0].configuration).toBe("./client/language-configuration.json");
  });
});

/**
 * One list (server/src/settings.ts), three readers: the settings page of VS
 * Code, the README and docs/other-editors.md. A name, type, default or bound
 * that differs makes a setting do something else than its description says.
 */
describe("the settings in the list, the manifest and the documents are the same", () => {
  const { properties } = JSON.parse(readFileSync(EXTENSION_MANIFEST_PATH, "utf8")).contributes.configuration;

  test("the manifest has every setting of the list, and no other", () => {
    const inManifest = Object.fromEntries(Object.entries<any>(properties)
      .filter(([name]) => !CLIENT_ONLY_SETTINGS.includes(name.replace("pike.", "")))
      .map(([name, { type, default: initial, minimum, maximum, enum: accepted, items }]) =>
        [name, { type, default: initial, min: minimum, max: maximum, accepted, items: items?.type }]));
    const inList = Object.fromEntries(Object.values(SETTING_RULES).map((rule) => [`pike.${rule.setting}`, {
      type: rule.type, default: rule.default,
      min: rule.type === "number" ? rule.min : undefined, max: rule.type === "number" ? rule.max : undefined,
      accepted: rule.type === "string" ? rule.accepted : undefined, items: rule.type === "array" ? "string" : undefined,
    }]));
    expect(inManifest).toEqual(inList as typeof inManifest);
  });

  test("the names outside that comparison are these", () => {
    expect(CLIENT_ONLY_SETTINGS).toEqual(["languageServer.trace.server"]);
    expect(Object.keys(START_OPTION_RULES)).toEqual(["trust", "showReferencesCommand", "compilerChecksNotification", "pikeNotFoundNotification"]);
  });

  test("docs/other-editors.md is current; if not, run: bun scripts/settings-table.ts", () => {
    expect(staleSettingsPage()).toBeNull();
    const page = readFileSync("docs/other-editors.md", "utf8");
    for (const option of Object.keys(START_OPTION_RULES)) expect(page).toContain(`| \`${option}\` |`);
  });

  test("the README names every setting with its default", () => {
    const readme = readFileSync("README.md", "utf8");
    const rows = [...readme.matchAll(/^\| `([\w.]+)` \| `([^`]*)` \|/gm)].map(([, name, initial]) =>
      [name.startsWith("pike.") ? name : `pike.languageServer.${name}`, initial]);
    const expected = Object.entries<any>(properties).map(([name, { default: initial }]) => [name, JSON.stringify(initial)]);
    expect(Object.fromEntries(rows)).toEqual(Object.fromEntries(expected));
  });
});
