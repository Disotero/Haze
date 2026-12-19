// node --test: the isolated plugin execution context — lifecycle, relay
// round-trip, timeout, and cleanup on destroy/unresponsive. A fake window
// factory and manual timers stand in for Electron.
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { createPluginContext } = require("../src/main/plugin-context");

function fakeFactory() {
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
  return { factory, created };
}

function manualTimers() {
  const jobs = new Map();
  let n = 0;
  return {
    setTimeout: (fn) => {
      const id = ++n;
      jobs.set(id, fn);
      return id;
    },
    clearTimeout: (id) => jobs.delete(id),
    fireAll: () => {
      for (const [, fn] of [...jobs]) fn();
      jobs.clear();
    },
    size: () => jobs.size,
  };
}

test("ensure creates one context and reuses it while alive", () => {
  const { factory, created } = fakeFactory();
  const ctx = createPluginContext({ createWindow: factory });
  const a = ctx.ensure();
  const b = ctx.ensure();
  assert.strictEqual(a, b);
  assert.strictEqual(created.length, 1);
  assert.strictEqual(ctx.isAlive(), true);
});

test("run relays through the context and resolves from its reply", async () => {
  const { factory, created } = fakeFactory();
  const ctx = createPluginContext({ createWindow: factory });
  const p = ctx.run({ pluginId: "p1", action: "app:launch", params: { path: "x" } });
  const wc = created[0].webContents;
  assert.strictEqual(wc.sent.length, 1);
  assert.strictEqual(wc.sent[0].ch, "plugin:run");
  const { id } = wc.sent[0].payload;
  assert.strictEqual(ctx.pendingCount(), 1);
  ctx.resolve({ id, ok: true, result: "launched" });
  const r = await p;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.result, "launched");
  assert.strictEqual(ctx.pendingCount(), 0);
});

test("a relay timeout resolves with an error, not a hang", async () => {
  const { factory } = fakeFactory();
  const timers = manualTimers();
  const ctx = createPluginContext({ createWindow: factory, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  const p = ctx.run({ pluginId: "p1", action: "notify", params: {} });
  assert.strictEqual(timers.size(), 1);
  timers.fireAll();
  const r = await p;
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /таймаут/);
  assert.strictEqual(ctx.pendingCount(), 0);
});

test("destroy rejects in-flight relays and tears the window down", async () => {
  const { factory, created } = fakeFactory();
  const ctx = createPluginContext({ createWindow: factory });
  const p = ctx.run({ pluginId: "p1", action: "app:launch", params: {} });
  assert.strictEqual(ctx.pendingCount(), 1);
  ctx.destroy();
  const r = await p;
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /уничтожен/);
  assert.strictEqual(ctx.isAlive(), false);
  assert.strictEqual(created[0].isDestroyed(), true);
  assert.strictEqual(ctx.pendingCount(), 0);
});

test("after destroy, ensure builds a fresh context (no stale grants)", () => {
  const { factory, created } = fakeFactory();
  const ctx = createPluginContext({ createWindow: factory });
  ctx.ensure();
  ctx.destroy();
  ctx.ensure();
  assert.strictEqual(created.length, 2);
  assert.notStrictEqual(created[0], created[1]);
});

test("an unresponsive context is destroyed", () => {
  const { factory, created } = fakeFactory();
  const ctx = createPluginContext({ createWindow: factory });
  ctx.ensure();
  created[0].webContents.emit("unresponsive");
  assert.strictEqual(ctx.isAlive(), false);
});

test("a crashed renderer destroys the context and clears pending", async () => {
  const { factory, created } = fakeFactory();
  const ctx = createPluginContext({ createWindow: factory });
  const p = ctx.run({ pluginId: "p1", action: "app:launch", params: {} });
  created[0].webContents.emit("render-process-gone");
  const r = await p;
  assert.strictEqual(r.ok, false);
  assert.strictEqual(ctx.isAlive(), false);
});

test("unknown reply ids are ignored; a failing factory degrades gracefully", async () => {
  const { factory } = fakeFactory();
  const ctx = createPluginContext({ createWindow: factory });
  ctx.resolve({ id: 999, ok: true }); // no pending → no throw
  const bad = createPluginContext({
    createWindow: () => {
      throw new Error("no window");
    },
  });
  const r = await bad.run({ pluginId: "p1", action: "notify", params: {} });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /недоступен/);
});
