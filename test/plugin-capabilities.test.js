// node --test: the formal capability model (pure data + checks).
const test = require("node:test");
const assert = require("node:assert");
const {
  CAPABILITIES,
  CAPABILITY_NAMES,
  defaultGrants,
  normalizeGrants,
  capabilityForAction,
  isSensitiveAction,
  grantsFor,
  validatePermissions,
  describeAction,
} = require("../src/main/plugin-capabilities");

test("defaults: network on for compat, localdb quiet-but-off, every sensitive capability off", () => {
  const g = defaultGrants();
  assert.strictEqual(g.network, true);
  for (const name of CAPABILITY_NAMES) {
    if (name === "network") continue;
    assert.strictEqual(g[name], false, name);
  }
  assert.strictEqual(CAPABILITIES.network.sensitive, false);
  // localdb: no per-action dialog (a quick-add widget must stay quick), but
  // it is OFF until the user explicitly grants it.
  assert.strictEqual(CAPABILITIES.localdb.sensitive, false);
  assert.strictEqual(CAPABILITIES.localdb.default, false);
  for (const name of CAPABILITY_NAMES) {
    if (name === "network" || name === "localdb") continue;
    assert.strictEqual(CAPABILITIES[name].sensitive, true, name);
  }
});

test("normalizeGrants coerces to booleans, drops unknown keys, fills missing ones", () => {
  const g = normalizeGrants({ network: false, launch: 1, system: "yes", bogus: true });
  assert.strictEqual(g.network, false);
  assert.strictEqual(g.launch, true);
  assert.strictEqual(g.system, true);
  assert.strictEqual(g.dialogs, false); // missing → default
  assert.ok(!("bogus" in g));
  // junk shapes fall back to defaults
  assert.deepStrictEqual(normalizeGrants(null), defaultGrants());
  assert.deepStrictEqual(normalizeGrants([1, 2]), defaultGrants());
  assert.deepStrictEqual(normalizeGrants("x"), defaultGrants());
});

test("action → capability mapping and sensitivity", () => {
  assert.strictEqual(capabilityForAction("plugin:request"), "network");
  assert.strictEqual(capabilityForAction("system:power"), "system");
  assert.strictEqual(capabilityForAction("app:launch"), "launch");
  assert.strictEqual(capabilityForAction("dialog:pick"), "dialogs");
  assert.strictEqual(capabilityForAction("open:external"), "external");
  assert.strictEqual(capabilityForAction("notify"), "notify");
  assert.strictEqual(capabilityForAction("settings:set"), "settings");
  for (const a of ["quickdb:status", "quickdb:categories", "quickdb:accounts", "quickadd:moneta", "quickadd:knigay"]) {
    assert.strictEqual(capabilityForAction(a), "localdb", a);
    assert.strictEqual(isSensitiveAction(a), false, a);
  }
  assert.strictEqual(capabilityForAction("nope:nothing"), null);
  assert.strictEqual(isSensitiveAction("plugin:request"), false);
  assert.strictEqual(isSensitiveAction("system:power"), true);
  assert.strictEqual(isSensitiveAction("nope:nothing"), false);
});

test("grantsFor merges stored grants over the defaults", () => {
  const s = { pluginPermissions: { p1: { launch: true } } };
  const g = grantsFor(s, "p1");
  assert.strictEqual(g.launch, true);
  assert.strictEqual(g.network, true); // default kept
  assert.strictEqual(g.system, false);
  // unknown plugin → pure defaults
  assert.deepStrictEqual(grantsFor(s, "missing"), defaultGrants());
  assert.deepStrictEqual(grantsFor({}, "p1"), defaultGrants());
});

test("validatePermissions: requests only, known names, dedup, malformed rejected", () => {
  assert.deepStrictEqual(validatePermissions(undefined), { value: [] });
  assert.deepStrictEqual(validatePermissions(["network", "launch", "network"]), { value: ["network", "launch"] });
  assert.ok(validatePermissions("network").error);
  assert.ok(validatePermissions(["bogus"]).error);
  assert.ok(validatePermissions([1]).error);
});

test("describeAction is readable and never throws on malformed params", () => {
  assert.match(describeAction("system:power", { action: "shutdown" }), /завершение работы/);
  assert.match(describeAction("app:launch", { path: "C:\\app.exe" }), /C:\\app\.exe/);
  assert.match(describeAction("open:external", { url: "https://x.com" }), /https:\/\/x\.com/);
  assert.ok(typeof describeAction("notify", null) === "string");
  assert.ok(typeof describeAction("unknown", { a: 1 }) === "string");
  // long values are clipped
  assert.ok(describeAction("app:launch", { path: "x".repeat(500) }).length < 220);
});
