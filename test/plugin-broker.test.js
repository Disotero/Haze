// node --test: the broker policy engine — grant/deny/revocation, confirmation
// accept/deny, the builtin-impersonation guard, and the journal. Every side
// effect is injected, so no Electron is needed.
const test = require("node:test");
const assert = require("node:assert");
const { createBroker, builtinSensitive } = require("../src/main/plugin-broker");
const { defaultGrants } = require("../src/main/plugin-capabilities");

function harness(overrides = {}) {
  const state = {
    settings: { pluginPermissions: { p1: { ...defaultGrants(), launch: true, system: true } }, widgets: { p1: true } },
    plugins: { p1: { id: "p1", name: "Плагин Один" } },
    enabled: new Set(["p1"]),
    trusted: false,
    confirmAnswer: true,
    confirmCalls: [],
    execCalls: [],
    execImpl: async () => "done",
    journal: [],
  };
  const broker = createBroker({
    getSettings: () => state.settings,
    getPlugin: (id) => state.plugins[id] || null,
    isPluginEnabled: (id) => state.enabled.has(id),
    anyPluginEnabled: () => state.enabled.size > 0,
    isTrustedSender: () => state.trusted,
    confirm: async (req) => {
      state.confirmCalls.push(req);
      return state.confirmAnswer;
    },
    execute: async (action, params, ctx) => {
      state.execCalls.push({ action, params, ctx });
      return state.execImpl(action, params, ctx);
    },
    journal: (e) => state.journal.push(e),
    now: () => 1000,
  });
  return { broker, state };
}

test("unknown action is rejected and journaled", async () => {
  const { broker, state } = harness();
  const r = await broker.handle({ action: "nope", pluginId: "p1" }, {});
  assert.strictEqual(r.ok, false);
  assert.strictEqual(state.execCalls.length, 0);
  assert.strictEqual(state.journal.at(-1).decision, "error");
});

test("unknown or broken plugin is rejected", async () => {
  const { broker, state } = harness();
  assert.strictEqual((await broker.handle({ action: "app:launch", pluginId: "ghost" }, {})).ok, false);
  state.plugins.p1 = { id: "p1", name: "x", error: "broken" };
  assert.strictEqual((await broker.handle({ action: "app:launch", pluginId: "p1" }, {})).ok, false);
  assert.strictEqual(state.execCalls.length, 0);
});

test("a disabled plugin is revoked even if it still has grants", async () => {
  const { broker, state } = harness();
  state.enabled.delete("p1");
  const r = await broker.handle({ action: "app:launch", pluginId: "p1", params: { path: "x" } }, {});
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.revoked, true);
  assert.strictEqual(state.journal.at(-1).decision, "revoked");
});

test("missing capability is denied (grant checked in main, not the UI)", async () => {
  const { broker, state } = harness();
  // p1 has launch+system but NOT dialogs
  const r = await broker.handle({ action: "dialog:pick", pluginId: "p1", params: { kind: "image" } }, {});
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.denied, true);
  assert.strictEqual(state.execCalls.length, 0);
  assert.strictEqual(state.confirmCalls.length, 0); // no grant → no dialog even
  assert.match(state.journal.at(-1).error, /нет разрешения/);
});

test("granted sensitive action asks for confirmation; accept executes, deny does not", async () => {
  const { broker, state } = harness();
  state.confirmAnswer = true;
  let r = await broker.handle({ action: "app:launch", pluginId: "p1", params: { path: "C:\\a.exe" } }, {});
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.result, "done");
  assert.strictEqual(state.confirmCalls.length, 1);
  assert.strictEqual(state.confirmCalls[0].pluginName, "Плагин Один");
  assert.match(state.confirmCalls[0].summary, /C:\\a\.exe/);
  assert.strictEqual(state.execCalls.length, 1);

  state.confirmAnswer = false;
  r = await broker.handle({ action: "app:launch", pluginId: "p1", params: { path: "C:\\a.exe" } }, {});
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.denied, true);
  assert.strictEqual(state.execCalls.length, 1); // not executed again
  assert.strictEqual(state.journal.at(-1).decision, "denied");
});

test("network is non-sensitive: granted → executes without a confirmation dialog", async () => {
  const { broker, state } = harness();
  const r = await broker.handle({ action: "plugin:request", pluginId: "p1", params: { url: "https://x.com" } }, {});
  assert.strictEqual(r.ok, true);
  assert.strictEqual(state.confirmCalls.length, 0);
  assert.strictEqual(state.execCalls.length, 1);
});

test("a plugin writing its OWN config slice needs no settings grant or confirmation", async () => {
  const { broker, state } = harness();
  // p1 has no `settings` grant, but own cfg is always allowed
  const r = await broker.handle(
    { action: "settings:entry", pluginId: "p1", params: { map: "plugins", key: "p1", value: { a: 1 } } },
    {}
  );
  assert.strictEqual(r.ok, true);
  assert.strictEqual(state.confirmCalls.length, 0);
  // writing a DIFFERENT plugin's slice or a global map is privileged → denied (no grant)
  const r2 = await broker.handle({ action: "settings:entry", pluginId: "p1", params: { map: "plugins", key: "other", value: {} } }, {});
  assert.strictEqual(r2.ok, false);
});

test("revocation takes effect immediately: grants are read live each call", async () => {
  const { broker, state } = harness();
  state.confirmAnswer = true;
  assert.strictEqual((await broker.handle({ action: "app:launch", pluginId: "p1", params: { path: "x" } }, {})).ok, true);
  // user revokes the launch grant in settings (no restart)
  state.settings = { ...state.settings, pluginPermissions: { p1: { ...defaultGrants() } } };
  const r = await broker.handle({ action: "app:launch", pluginId: "p1", params: { path: "x" } }, {});
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.denied, true);
});

test("builtin from a trusted UI window executes without confirmation", async () => {
  const { broker, state } = harness();
  state.trusted = true;
  const r = await broker.handle({ action: "system:power", params: { action: "sleep" } }, {});
  assert.strictEqual(r.ok, true);
  assert.strictEqual(state.confirmCalls.length, 0);
  assert.strictEqual(state.journal.at(-1).decision, "builtin");
});

test("builtin from widgets with NO plugins enabled executes silently (backward compat)", async () => {
  const { broker, state } = harness();
  state.enabled.clear();
  state.trusted = false;
  const r = await broker.handle({ action: "system:power", params: { action: "sleep" } }, {});
  assert.strictEqual(r.ok, true);
  assert.strictEqual(state.confirmCalls.length, 0);
});

test("builtin impersonation guard: widgets + plugins enabled → sensitive builtin needs confirmation", async () => {
  const { broker, state } = harness();
  state.trusted = false; // widgets window, p1 enabled
  state.confirmAnswer = false;
  const r = await broker.handle({ action: "system:power", params: { action: "shutdown" } }, {});
  assert.strictEqual(r.ok, false);
  assert.strictEqual(state.confirmCalls.length, 1);
  assert.strictEqual(state.execCalls.length, 0);
  // accepting still works (a genuine builtin click when plugins are on)
  state.confirmAnswer = true;
  assert.strictEqual((await broker.handle({ action: "system:power", params: { action: "sleep" } }, {})).ok, true);
});

test("executor errors are reported and journaled, never thrown", async () => {
  const { broker, state } = harness();
  state.execImpl = async () => {
    throw new Error("disk refused");
  };
  const r = await broker.handle({ action: "plugin:request", pluginId: "p1", params: { url: "https://x.com" } }, {});
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /disk refused/);
  assert.strictEqual(state.journal.at(-1).decision, "error");
});

test("malformed request objects are rejected", async () => {
  const { broker } = harness();
  for (const req of [null, "x", [], { action: 5 }]) {
    const r = await broker.handle(req, {});
    assert.strictEqual(r.ok, false);
  }
});

test("builtinSensitive: benign widget data never nags, system changes do", () => {
  assert.strictEqual(builtinSensitive("plugin:request", {}), false);
  assert.strictEqual(builtinSensitive("settings:entry", { map: "layout" }), false);
  assert.strictEqual(builtinSensitive("settings:entry", { map: "sizes" }), false);
  assert.strictEqual(builtinSensitive("settings:entry", { map: "plugins" }), false);
  assert.strictEqual(builtinSensitive("settings:entry", { map: "launchers" }), true);
  assert.strictEqual(builtinSensitive("settings:set", { patch: { notes: "x" } }), false);
  assert.strictEqual(builtinSensitive("settings:set", { patch: { autostart: true } }), true);
  assert.strictEqual(builtinSensitive("settings:set", { patch: { wallpaper: {} } }), true);
  assert.strictEqual(builtinSensitive("system:power", { action: "sleep" }), true);
});

test("benign builtin layout save executes silently even with plugins enabled", async () => {
  const { broker, state } = harness();
  state.trusted = false; // widgets, p1 enabled
  const r = await broker.handle({ action: "settings:entry", params: { map: "layout", key: "w1", value: { x: 0.1, y: 0.2 } } }, {});
  assert.strictEqual(r.ok, true);
  assert.strictEqual(state.confirmCalls.length, 0);
  // a system-affecting builtin settings write still confirms
  const r2 = await broker.handle({ action: "settings:set", params: { patch: { autostart: true } } }, {});
  assert.strictEqual(r2.ok, true); // confirmAnswer defaults true
  assert.strictEqual(state.confirmCalls.length, 1);
});
