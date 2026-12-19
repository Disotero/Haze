// node --test: integration of the broker + isolated execution context + the
// main-side sender authorization, mirroring main.js's wiring:
//   widgets "plugin:relay" → context.run → "plugin:run" → (minimal preload)
//   "plugin:broker" (sender = context) → broker.handle → "plugin:done" → resolve.
// Covers confirmation accept/deny, grant enforcement, revocation, context
// destruction, and the direct-IPC bypass (a plugin-attributed broker call that
// does NOT come from the isolated context is refused in main).
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { createBroker, brokerSenderAllowed } = require("../src/main/plugin-broker");
const { createPluginContext } = require("../src/main/plugin-context");
const { defaultGrants } = require("../src/main/plugin-capabilities");

function setup() {
  const created = [];
  const factory = () => {
    let destroyed = false;
    const wc = new EventEmitter();
    wc.sent = [];
    wc.send = (ch, payload) => wc.sent.push({ ch, payload });
    wc.isDestroyed = () => destroyed;
    wc.session = { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} };
    wc.setWindowOpenHandler = () => {};
    const win = new EventEmitter();
    win.webContents = wc;
    win.isDestroyed = () => destroyed;
    win.destroy = () => {
      destroyed = true;
      win.emit("closed");
    };
    created.push(win);
    return win;
  };

  const state = {
    settings: { pluginPermissions: { p1: { ...defaultGrants(), launch: true } }, widgets: { p1: true } },
    confirmAnswer: true,
    confirmCalls: [],
    execCalls: [],
    journal: [],
  };
  const broker = createBroker({
    getSettings: () => state.settings,
    getPlugin: (id) => (id === "p1" ? { id: "p1", name: "Плагин Один" } : null),
    isPluginEnabled: (id) => Boolean(state.settings.widgets[id]),
    anyPluginEnabled: () => Object.values(state.settings.widgets).some(Boolean),
    isTrustedSender: (sender) => sender !== "widgets",
    confirm: async (req) => {
      state.confirmCalls.push(req);
      return state.confirmAnswer;
    },
    execute: async (action, params) => {
      state.execCalls.push({ action, params });
      return `executed:${action}`;
    },
    journal: (e) => state.journal.push(e),
    now: () => 1000,
  });
  const ctx = createPluginContext({ createWindow: factory });

  // Mimic main.js: relay a widgets request through the context. The context's
  // minimal preload answers plugin:run by calling plugin:broker (sender = the
  // context webContents) and relaying the reply back via plugin:done.
  function relay(req, { forgeFromWidgets = false } = {}) {
    const p = ctx.run(req);
    const wc = created[created.length - 1].webContents;
    const sent = wc.sent[wc.sent.length - 1].payload;
    const fromContext = !forgeFromWidgets;
    if (!brokerSenderAllowed(fromContext, Boolean(sent.pluginId))) {
      ctx.resolve({ id: sent.id, ok: false, error: "plugin:broker: только из изолированного контекста" });
      return p;
    }
    const sender = fromContext ? wc : "widgets";
    broker.handle({ pluginId: sent.pluginId, action: sent.action, params: sent.params }, sender).then((r) => ctx.resolve({ id: sent.id, ...r }));
    return p;
  }

  return { ctx, broker, state, relay, created };
}

test("granted sensitive action: relay → confirm(accept) → execute → result", async () => {
  const { relay, state } = setup();
  const r = await relay({ pluginId: "p1", action: "app:launch", params: { path: "C:\\a.exe" } });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.result, "executed:app:launch");
  assert.strictEqual(state.confirmCalls.length, 1);
  assert.strictEqual(state.confirmCalls[0].pluginName, "Плагин Один");
  assert.strictEqual(state.execCalls.length, 1);
  assert.strictEqual(state.journal.at(-1).decision, "allowed");
});

test("confirmation deny: relay resolves denied, nothing executed", async () => {
  const { relay, state } = setup();
  state.confirmAnswer = false;
  const r = await relay({ pluginId: "p1", action: "app:launch", params: { path: "x" } });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.denied, true);
  assert.strictEqual(state.execCalls.length, 0);
});

test("missing grant: relay resolves denied without a dialog", async () => {
  const { relay, state } = setup();
  const r = await relay({ pluginId: "p1", action: "system:power", params: { action: "shutdown" } });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.denied, true);
  assert.strictEqual(state.confirmCalls.length, 0);
  assert.strictEqual(state.execCalls.length, 0);
});

test("network grant on by default: request executes without confirmation", async () => {
  const { relay, state } = setup();
  const r = await relay({ pluginId: "p1", action: "plugin:request", params: { url: "https://x.com" } });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(state.confirmCalls.length, 0);
});

test("direct-IPC bypass: a plugin broker call forged from widgets is refused in main", async () => {
  const { relay, state } = setup();
  // forgeFromWidgets simulates a plugin invoking plugin:broker directly from
  // the widgets renderer (not through the isolated context).
  const r = await relay({ pluginId: "p1", action: "app:launch", params: { path: "x" } }, { forgeFromWidgets: true });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /изолированного контекста/);
  assert.strictEqual(state.execCalls.length, 0);
  assert.strictEqual(state.confirmCalls.length, 0);
});

test("sender authorization: builtin (no pluginId) allowed from widgets, plugin needs context", () => {
  assert.strictEqual(brokerSenderAllowed(false, false), true); // builtin from widgets
  assert.strictEqual(brokerSenderAllowed(true, false), true); // builtin from context
  assert.strictEqual(brokerSenderAllowed(true, true), true); // plugin from context
  assert.strictEqual(brokerSenderAllowed(false, true), false); // plugin from widgets → bypass closed
});

test("revocation mid-session: removing the grant denies the next relay", async () => {
  const { relay, state } = setup();
  assert.strictEqual((await relay({ pluginId: "p1", action: "app:launch", params: { path: "x" } })).ok, true);
  state.settings = { ...state.settings, pluginPermissions: { p1: defaultGrants() } };
  const r = await relay({ pluginId: "p1", action: "app:launch", params: { path: "x" } });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.denied, true);
});

test("destroying the context rejects an in-flight relay (no grant outlives it)", async () => {
  const { ctx, relay } = setup();
  // Start a relay but do not let the context answer; destroy mid-flight.
  const p = ctx.run({ pluginId: "p1", action: "app:launch", params: {} });
  ctx.destroy();
  const r = await p;
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /уничтожен/);
  // a subsequent relay rebuilds a fresh context
  const r2 = await relay({ pluginId: "p1", action: "app:launch", params: { path: "x" } });
  assert.strictEqual(r2.ok, true);
});
