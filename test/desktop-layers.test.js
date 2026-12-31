const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createDesktopLayers, workArea } = require("../src/main/desktop-layers");

const main = { id: 1, scaleFactor: 1.5, bounds: { x: 0, y: 0, width: 1280, height: 800 } };
const left = { id: -7, scaleFactor: 1, bounds: { x: -1080, y: -250, width: 1080, height: 1920 } };
for (const d of [main, left]) d.workArea = { ...d.bounds, height: d.bounds.height - 40 };

function harness() {
  const options = { displayMode: "primary", wallpaper: { type: "file" }, liveGlass: true, glassStyle: "frost" };
  let displays = [main, left];
  const screen = {
    getPrimaryDisplay: () => main, getAllDisplays: () => displays,
    dipToScreenRect(_, r) {
      const sf = r.x < 0 ? 1 : 1.5;
      return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v * sf]));
    },
  };
  class Window extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts;
      this.webContents = {
        send: (msg, arg) => { this.last = [msg, arg]; },
        setAudioMuted: (value) => { this.muted = value; }, focus() {},
      };
    }
    getBounds() { return this.opts; }
    setBounds(opts) { this.opts = { ...this.opts, ...opts }; }
    setIgnoreMouseEvents(value) { this.ignore = value; }
    setFocusable(value) { this.focusable = value; }
    isDestroyed() { return Boolean(this.destroyed); }
    destroy() { this.destroyed = true; }
    isVisible() { return Boolean(this.visible); }
    hide() { this.visible = false; }
    showInactive() { this.visible = true; }
    loadFile() { this.emit("ready-to-show"); }
  }
  const desktop = {
    attachToWallpaper(w, b, origin) { w.physical = b; w.origin = origin; return {}; },
    setOwner() {}, sendToBottom() {}, pinToDesktop() {}, refreshSystemWallpaper() {},
    takeFocus() {}, setCaptureExcluded() {},
  };
  const ipc = new EventEmitter();
  ipc.handle = ipc.on;
  const layers = createDesktopLayers({
    BrowserWindow: Window, screen, desktop, rendererDir: ".", settings: { get: () => options },
    webPrefs: (role) => role, logConsole() {}, logError() {}, overlay: () => ({ edge: "top", size: 34 }),
    ownHwnds: () => new Set(), gameHard: () => false, gaming: () => false,
  });
  layers.bind(ipc);
  const win = (role, id) => layers.allWindows().find((w) => w.opts.webPreferences === role && layers.displayFor(w.webContents).current === String(id));
  return { layers, ipc, win, options, unplug() { displays = [main]; layers.sync(); } };
}

test("per-display layers use physical wallpaper bounds, one audio source and keep the primary alive", (t) => {
  const { layers, options, win, unplug } = harness();
  t.after(layers.destroy);
  layers.sync();
  const original = win("widgets", 1);
  assert.equal(layers.allWindows().length, 2);
  assert.equal(original.opts.y, 34);
  assert.equal(win("wallpaper", 1).physical.width, 1920);
  assert.deepEqual(win("wallpaper", 1).origin, { x: -1080, y: -250 });
  options.displayMode = "all";
  layers.sync();
  layers.sync();
  assert.equal(layers.allWindows().length, 4);
  const second = win("widgets", -7);
  assert.equal(second.opts.y, -250);
  assert.equal(win("wallpaper", -7).muted, true);
  assert.equal(win("wallpaper", 1).muted, false);
  unplug();
  assert(second.destroyed);
  assert.equal(win("widgets", 1), original);
  assert.deepEqual(win("wallpaper", 1).origin, { x: 0, y: 0 });
  assert.equal(layers.allWindows().length, 2);
});

test("secondary hit, focus, broker classification, live glass and game mode stay scoped", (t) => {
  const { ipc, options, layers, win } = harness();
  t.after(layers.destroy);
  options.displayMode = "all";
  options.wallpaper.type = "we";
  layers.sync();
  const w = win("widgets", -7);
  const event = { sender: w.webContents };
  assert(layers.isWidgetSender(event.sender));
  assert(!layers.isWidgetSender({}));
  ipc.emit("widgets:ready", event);
  ipc.emit("widgets:focus", event);
  ipc.emit("widgets:hit", event, true);
  assert.equal(w.ignore, false);
  assert.equal(w.focusable, true);
  assert.equal(win("widgets", 1).ignore, true);
  assert.equal(win("wallpaper", -7), undefined);
  const glass = win("glass", -7);
  assert(!layers.isWidgetSender(glass.webContents));
  ipc.emit("glass:rects", event, [{ x: 12, y: 15, w: 60, h: 44, r: 5 }]);
  assert.equal(glass.last[0], "glass:rects");
  layers.setHidden(true);
  assert(!w.visible && !glass.visible);
  layers.setHidden(false);
  assert(w.visible && glass.visible && !win("widgets", 1).visible);
  options.lowPower = true;
  layers.sync();
  assert(glass.destroyed && !w.destroyed);
  options.displayMode = "primary";
  layers.sync();
  assert(w.destroyed);
  assert.equal(layers.allWindows().length, 1);
});

test("work area respects the overlay without mutating screen data", () => {
  assert.deepEqual(workArea(main, { edge: "left", size: 54 }), { x: 54, y: 0, width: 1226, height: 760 });
  assert.equal(main.workArea.x, 0);
});

test("widget routing falls back on disconnect and restores the preferred display", async () => {
  const { targetDisplay } = await import("../src/renderer/shared/displays.js");
  const s = { displayMode: "all", widgetDisplays: { notes: "-7" } };
  const info = { primary: "1", screens: [{ id: "1" }, { id: "-7" }] };
  assert.equal(targetDisplay(s, info, "notes"), "-7");
  assert.equal(targetDisplay(s, { ...info, screens: [{ id: "1" }] }, "notes"), "1");
  assert.equal(targetDisplay(s, info, "notes"), "-7");
  assert.equal(targetDisplay({ ...s, displayMode: "primary" }, info, "notes"), "1");
  assert.equal(targetDisplay(s, info, "other"), "1");
});

test("New Year follows local midnight, congratulates all day and rolls over", async () => {
  const { newYearState } = await import("../src/renderer/widgets/winter.js");
  assert.equal(newYearState(new Date(2026, 11, 31, 23, 59, 59, 800)).time, "00:00:01");
  assert.deepEqual(newYearState(new Date(2027, 0, 1)), { greeting: true, year: 2027 });
  assert.equal(newYearState(new Date(2027, 0, 1, 23, 59)).greeting, true);
  assert.equal(newYearState(new Date(2027, 0, 2)).year, 2028);
  assert.equal(newYearState(new Date(2028, 0, 2)).days, 365);
});
