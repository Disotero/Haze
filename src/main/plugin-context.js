// The isolated plugin execution context.
//
// A dedicated, hidden, sandboxed BrowserWindow with a MINIMAL preload
// (src/plugin-preload.js) that exposes nothing but the broker relay. It is the
// only renderer — besides Haze's own trusted UI windows — whose privileged
// plugin IPC the main process accepts: a plugin action reaches main as
// "plugin:broker" from THIS context's webContents, never from the widgets
// renderer. The widgets layer merely relays a request here (see main.js
// "plugin:relay"); it cannot forge this context's identity.
//
// Why a separate window and not a WebContentsView inside the widgets layer:
// the widgets layer is one transparent, click-through window whose cards are
// measured by the glass clip, hit-test and drag logic. Embedding a separate
// view per plugin breaks that integration, and a view that shared the widgets
// preload would still expose the full IPC surface — a separate view alone is
// not a security boundary (docs/PLUGINS.md). The boundary here is the minimal
// preload + sandbox + main-side sender check, not the mere presence of a view.
//
// Lifecycle: created on demand when a plugin first needs a privileged action,
// destroyed when no plugins remain enabled or on quit. Destroying the context
// rejects every in-flight relay (no grant outlives its context). An
// unresponsive context is destroyed rather than left to hang a request.
//
// The window factory and timers are injected so `node --test` drives the
// lifecycle and relay cleanup without Electron.

const RELAY_TIMEOUT_MS = 120000; // a privileged action must not pend forever

function createPluginContext({ createWindow, log = () => {}, now = () => Date.now(), setTimeout: st = setTimeout, clearTimeout: ct = clearTimeout }) {
  let win = null;
  let seq = 0;
  const pending = new Map(); // id → { resolve, timer }

  function clearPending(reason) {
    for (const [, p] of pending) {
      ct(p.timer);
      p.resolve({ ok: false, error: reason });
    }
    pending.clear();
  }

  function wire(w) {
    const wc = w.webContents;
    // No site permissions, no navigation, no new windows: this context only
    // relays broker calls, it never browses.
    try {
      wc.session?.setPermissionRequestHandler?.((_w, _req, cb) => cb(false));
      wc.session?.setPermissionCheckHandler?.(() => false);
    } catch {
      // a fake window in tests may not carry a session
    }
    wc.on?.("will-navigate", (e) => e.preventDefault?.());
    wc.setWindowOpenHandler?.(() => ({ action: "deny" }));
    wc.on?.("unresponsive", () => {
      log("plugin-context", "контекст плагинов не отвечает — уничтожаю");
      destroy();
    });
    wc.on?.("render-process-gone", () => destroy());
    w.on?.("closed", () => {
      if (win === w) win = null;
      clearPending("plugin: контекст исполнения уничтожен");
    });
  }

  /** Create the context if needed; returns the live window (or null on failure). */
  function ensure() {
    if (win && !win.isDestroyed?.()) return win;
    try {
      win = createWindow();
      wire(win);
      return win;
    } catch (e) {
      log("plugin-context", `не удалось создать контекст: ${e.message}`);
      win = null;
      return null;
    }
  }

  function destroy() {
    const w = win;
    win = null;
    clearPending("plugin: контекст исполнения уничтожен");
    try {
      if (w && !w.isDestroyed?.()) w.destroy?.();
    } catch {
      // already gone
    }
  }

  const isAlive = () => Boolean(win && !win.isDestroyed?.());
  const webContents = () => (isAlive() ? win.webContents : null);

  /**
   * Relay one plugin action through the isolated context. Returns a promise
   * resolved by the context's "plugin:done" reply (or rejected on timeout /
   * destruction). The caller (main.js) has already checked the widgets sender.
   */
  function run(req) {
    const w = ensure();
    if (!w) return Promise.resolve({ ok: false, error: "plugin: контекст исполнения недоступен" });
    const id = ++seq;
    return new Promise((resolve) => {
      const timer = st(() => {
        pending.delete(id);
        resolve({ ok: false, error: "plugin: таймаут действия в контексте исполнения" });
      }, RELAY_TIMEOUT_MS);
      pending.set(id, { resolve, timer });
      try {
        w.webContents.send("plugin:run", { id, ...req });
      } catch (e) {
        ct(timer);
        pending.delete(id);
        resolve({ ok: false, error: `plugin: ${e.message}` });
      }
    });
  }

  /** Resolve a relay from the context's reply; unknown ids are ignored. */
  function resolve(reply) {
    if (!reply || typeof reply !== "object") return;
    const p = pending.get(reply.id);
    if (!p) return;
    pending.delete(reply.id);
    ct(p.timer);
    p.resolve({ ok: Boolean(reply.ok), result: reply.result, error: reply.error, denied: reply.denied, revoked: reply.revoked });
  }

  const pendingCount = () => pending.size;

  return { ensure, destroy, isAlive, webContents, run, resolve, pendingCount };
}

module.exports = { createPluginContext, RELAY_TIMEOUT_MS };
