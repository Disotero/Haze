// node --test: capability grants in settings (defaults, migration, normalize)
// and the manifest `permissions` declaration. Electron's app is mocked.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haze-perm-test-"));
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") return { app: { getPath: () => dir, getVersion: () => "0.4.1" } };
  return load.call(this, request, ...rest);
};
const settings = require("../src/main/settings");
const { validateManifest } = require("../src/main/plugins-schema");
const { defaultGrants } = require("../src/main/plugin-capabilities");

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("attachPlugins seeds default grants (migration for pre-capability plugins)", () => {
  settings.attachPlugins([{ id: "perm-a", defaults: {} }, { id: "perm-broken", error: "nope" }]);
  assert.deepStrictEqual(settings.DEFAULTS.pluginPermissions["perm-a"], defaultGrants());
  assert.strictEqual(settings.DEFAULTS.pluginPermissions["perm-a"].network, true);
  assert.strictEqual(settings.DEFAULTS.pluginPermissions["perm-a"].launch, false);
  assert.ok(!("perm-broken" in settings.DEFAULTS.pluginPermissions));
});

test("merge keeps saved grants; normalize coerces junk and fills missing keys", () => {
  const merged = settings.merge(settings.DEFAULTS, {
    pluginPermissions: { "perm-a": { launch: true, network: false }, junk: "nope" },
  });
  const s = settings.normalize(merged);
  assert.strictEqual(s.pluginPermissions["perm-a"].launch, true);
  assert.strictEqual(s.pluginPermissions["perm-a"].network, false);
  assert.strictEqual(s.pluginPermissions["perm-a"].system, false); // filled default
  assert.ok(!("junk" in s.pluginPermissions), "non-object grant dropped");
  // a fresh normalize of defaults still gives every attached plugin network on
  const fresh = settings.normalize(settings.merge(settings.DEFAULTS, {}));
  assert.strictEqual(fresh.pluginPermissions["perm-a"].network, true);
});

test("manifest permissions: valid declaration passes and is normalized", () => {
  const r = validateManifest(JSON.stringify({ id: "perm-x", name: "X", version: "1.0.0", permissions: ["network", "launch"] }));
  assert.strictEqual(r.error, undefined);
  assert.deepStrictEqual(r.value.permissions, ["network", "launch"]);
});

test("manifest without permissions defaults to an empty request list", () => {
  const r = validateManifest(JSON.stringify({ id: "perm-y", name: "Y", version: "1.0.0" }));
  assert.strictEqual(r.error, undefined);
  assert.deepStrictEqual(r.value.permissions, []);
});

test("manifest permissions: unknown names and malformed shapes are rejected", () => {
  assert.ok(validateManifest(JSON.stringify({ id: "perm-z", name: "Z", version: "1.0.0", permissions: ["root"] })).error);
  assert.ok(validateManifest(JSON.stringify({ id: "perm-z", name: "Z", version: "1.0.0", permissions: "network" })).error);
});
