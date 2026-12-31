// Electron uses DIP for BrowserWindow. Explorer and the overlap watcher use
// physical pixels. Convert each display separately, including negative origins.
const path = require("node:path");
const { sanitizeRects } = require("./validate");

const alive = (w) => Boolean(w && !w.isDestroyed());

function workArea(display, overlay) {
  const a = { ...display.workArea };
  if (overlay?.edge === "top") a.y += overlay.size;
  if (overlay?.edge === "left") a.x += overlay.size;
  if (overlay?.edge === "top" || overlay?.edge === "bottom") a.height -= overlay.size;
  if (overlay?.edge === "left" || overlay?.edge === "right") a.width -= overlay.size;
  return a;
}

function displayInfo(screen, current) {
  const primary = String(screen.getPrimaryDisplay().id);
  const screens = screen.getAllDisplays().map((d) => ({
    id: String(d.id),
    label: d.label || "",
    primary: String(d.id) === primary,
    bounds: d.bounds,
    scale: d.scaleFactor,
  })).sort((a, b) => Number(b.primary) - Number(a.primary) || a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
  return { screens, primary, current: current ?? primary };
}

function physicalDesktop(screen) {
  const rectangles = screen.getAllDisplays().map((d) => screen.dipToScreenRect(null, d.bounds));
  return { x: Math.min(...rectangles.map((r) => r.x)), y: Math.min(...rectangles.map((r) => r.y)) };
}

// One independent set of windows for each active display. No giant transparent
// window across mixed-DPI displays, and only one instance of each widget.
function createDesktopLayers({ BrowserWindow, screen, desktop, rendererDir, settings, webPrefs, logConsole, logError,
  overlay, ownHwnds, gameHard, gaming }) {
  const layers = new Map();
  const widgetSenders = new WeakSet();
  const bySender = new WeakMap();
  const primary = () => layers.get(String(screen.getPrimaryDisplay().id));
  const all = () => [...layers.values()];
  const allWindows = () => all().flatMap((l) => [l.wallpaper, l.widgets, l.glass]).filter(alive);
  const eachWidget = (fn) => all().forEach((l) => { if (alive(l.widgets)) fn(l.widgets); });
  const forSender = (sender) => {
    const l = bySender.get(sender);
    return l && layers.get(l.id) === l ? l : undefined;
  };
  const displayFor = (sender) => displayInfo(screen, forSender(sender)?.id);
  const widgetFor = (sender) => {
    const w = forSender(sender)?.widgets;
    return alive(w) && w.webContents === sender ? w : null;
  };

  function create(l, name, bounds) {
    const wallpaper = name === "wallpaper";
    const win = new BrowserWindow({
      ...bounds, frame: false, show: false, skipTaskbar: true, focusable: false, resizable: false,
      movable: false, minimizable: false, maximizable: false, hasShadow: false,
      thickFrame: false, transparent: !wallpaper,
      backgroundColor: wallpaper ? "#000000" : "#00000000",
      webPreferences: webPrefs(name),
    });
    l[name] = win;
    bySender.set(win.webContents, l);
    if (name === "widgets") widgetSenders.add(win.webContents);
    win.setIgnoreMouseEvents(true, { forward: name === "widgets" });
    logConsole(name + "@" + l.id, win);
    return win;
  }

  function attach(l) {
    if (!alive(l.wallpaper) || !l.wallReady) return;
    clearTimeout(l.retry);
    const rect = screen.dipToScreenRect(null, l.display.bounds);
    l.host = desktop.attachToWallpaper(l.wallpaper, rect, physicalDesktop(screen));
    if (!l.host) l.retry = setTimeout(() => attach(l), 3000);
  }

  function closeWallpaper(l) {
    clearTimeout(l.retry);
    if (alive(l.wallpaper)) l.wallpaper.destroy();
    l.wallpaper = l.host = null;
    l.wallReady = false;
  }

  function syncWallpaper(l, reposition) {
    if (settings.get().wallpaper.type === "we") return closeWallpaper(l);
    if (alive(l.wallpaper)) {
      if (reposition) attach(l);
      return;
    }
    const w = create(l, "wallpaper", l.display.bounds);
    w.once("ready-to-show", () => {
      if (w !== l.wallpaper || !alive(w)) return;
      l.wallReady = true;
      attach(l);
    });
    w.loadFile(path.join(rendererDir, "wallpaper", "index.html"));
  }

  function rearm(w) {
    if (!alive(w)) return;
    w.setIgnoreMouseEvents(true, { forward: true });
    w.webContents.send("widgets:rearm");
  }

  function pin(l) {
    const w = l.widgets;
    if (alive(l.glass)) {
      if (alive(w)) {
        desktop.setOwner(w, l.glass);
        desktop.sendToBottom(w);
      }
      desktop.pinToDesktop(l.glass);
    } else if (alive(w)) desktop.pinToDesktop(w);
    if (alive(w) && w.isVisible()) rearm(w);
  }

  function show(l, w, why) {
    if (!alive(w) || w !== l.widgets || l.shown) return;
    l.shown = true;
    console.log("[widgets@" + l.id + "] ready in " + (Date.now() - l.boot) + " ms (" + why + ")");
    if (!gameHard()) w.showInactive();
    pin(l);
    syncGlass(l);
  }

  function createWidgets(l) {
    const w = create(l, "widgets", l.area);
    l.boot = Date.now();
    l.shown = false;
    l.safety = setTimeout(() => show(l, w, "timeout"), 15000);
    w.on("blur", () => {
      if (!alive(w) || l.widgets !== w) return;
      w.setFocusable(false);
      pin(l);
    });
    // Recover just this display if a plugin freezes its renderer.
    w.on("unresponsive", () => {
      logError("widgets", "Слой виджетов не отвечает на экране " + l.id);
      clearTimeout(l.rescue);
      l.rescue = setTimeout(() => {
        if (!alive(w) || w !== l.widgets) return;
        const wc = w.webContents;
        wc.once("render-process-gone", () => { if (!wc.isDestroyed()) wc.reload(); });
        wc.forcefullyCrash();
      }, 12000);
      w.once("responsive", () => clearTimeout(l.rescue));
    });
    w.loadFile(path.join(rendererDir, "widgets", "index.html"));
  }

  function closeGlass(l) {
    if (!alive(l.glass)) return;
    // Destruction of an owner also destroys its owned windows on Windows.
    if (alive(l.widgets)) desktop.pinToDesktop(l.widgets);
    l.glass.destroy();
    l.glass = null;
    l.glassReady = l.frozen = false;
    l.clearSince = 0;
  }

  function syncGlass(l) {
    const s = settings.get();
    if (s.wallpaper.type !== "we" || !s.liveGlass || s.lowPower || s.glassStyle !== "frost" || !l.shown) {
      return closeGlass(l);
    }
    if (alive(l.glass)) return;
    const w = create(l, "glass", l.area);
    w.once("ready-to-show", () => {
      if (!alive(w) || l.glass !== w) return;
      l.glassReady = true;
      desktop.setCaptureExcluded(w, true);
      if (!gameHard()) w.showInactive();
      pin(l);
    });
    w.loadFile(path.join(rendererDir, "glass", "index.html"));
  }

  function release(l) {
    clearTimeout(l.safety);
    clearTimeout(l.rescue);
    closeGlass(l);
    closeWallpaper(l);
    if (alive(l.widgets)) l.widgets.destroy();
    layers.delete(l.id);
  }

  function sync() {
    const main = screen.getPrimaryDisplay();
    const active = settings.get().displayMode === "all" ? screen.getAllDisplays() : [main];
    const ids = new Set(active.map((d) => String(d.id)));
    for (const l of all()) if (!ids.has(l.id)) release(l);
    const origin = physicalDesktop(screen);
    for (const display of active) {
      const id = String(display.id);
      const l = layers.get(id) || { id, rects: [], frozen: false, clearSince: 0 };
      layers.set(id, l);
      l.display = display;
      const area = workArea(display, display.id === main.id ? overlay() : null);
      const key = JSON.stringify([display.bounds, display.scaleFactor, origin]);
      const moved = JSON.stringify(l.area) !== JSON.stringify(area) || key !== l.key;
      l.area = area;
      syncWallpaper(l, key !== l.key);
      l.key = key;
      if (!alive(l.widgets)) createWidgets(l);
      else if (moved) l.widgets.setBounds(area);
      if (alive(l.glass) && moved) l.glass.setBounds(area);
      syncGlass(l);
      // Audio belongs to one screen only, including HTML wallpapers.
      if (alive(l.wallpaper)) l.wallpaper.webContents.setAudioMuted(display.id !== main.id);
    }
  }

  function watch() {
    const own = ownHwnds();
    const progman = desktop.desktopOwner();
    for (const l of all()) {
      if (!alive(l.widgets) || (settings.get().wallpaper.type !== "we" && !alive(l.wallpaper))) {
        sync();
        continue;
      }
      if (alive(l.wallpaper) && l.wallReady && !desktop.isStillAttached(l.wallpaper, l.host)) {
        attach(l);
        pin(l);
      }
      if (gameHard()) continue;
      const under = (w, owner) => desktop.ownerOf(w) === owner && !desktop.hasAppWindowBelow(w, own);
      const ok = alive(l.glass)
        ? under(l.glass, progman) && under(l.widgets, desktop.hwndOf(l.glass))
        : under(l.widgets, progman);
      if (!ok) pin(l);
    }
  }

  function watchGlassOverlap() {
    const active = all().filter((l) => alive(l.glass) && alive(l.widgets));
    if (!active.length || gaming()) return;
    const windows = desktop.appWindows(ownHwnds(), { exe: false }).filter((w) => !w.minimized);
    const now = Date.now();
    for (const l of active) {
      const b = screen.dipToScreenRect(null, l.widgets.getBounds());
      const sf = l.display.scaleFactor;
      const hit = l.rects.some((r) => {
        const x = b.x + r.x * sf;
        const y = b.y + r.y * sf;
        return windows.some(({ rect: a }) => a.x < x + r.w * sf && x < a.x + a.width && a.y < y + r.h * sf && y < a.y + a.height);
      });
      if (hit) l.clearSince = 0;
      else if (!l.clearSince) l.clearSince = now;
      const frozen = hit || now - l.clearSince < 500;
      if (frozen !== l.frozen) {
        l.frozen = frozen;
        l.glass.webContents.send("glass:freeze", frozen);
      }
    }
  }

  function bind(ipc) {
    ipc.handle("displays:get", (e) => displayFor(e.sender));
    ipc.on("widgets:hit", (e, hit) => widgetFor(e.sender)?.setIgnoreMouseEvents(!hit, { forward: true }));
    ipc.on("widgets:ready", (e) => {
      const w = widgetFor(e.sender);
      if (!w) return;
      const l = forSender(e.sender);
      clearTimeout(l.safety);
      show(l, w, "ready");
      if (w.isVisible()) rearm(w);
    });
    ipc.on("widgets:focus", (e) => {
      const w = widgetFor(e.sender);
      if (!w) return;
      w.setFocusable(true);
      desktop.takeFocus(w);
      w.webContents.focus();
      pin(forSender(e.sender));
    });
    ipc.on("glass:ready", (e) => {
      const l = forSender(e.sender);
      if (l?.glass?.webContents === e.sender && alive(l.widgets)) l.widgets.webContents.send("glass:resend");
    });
    ipc.on("glass:rects", (e, rects) => {
      if (!widgetFor(e.sender)) return;
      const l = forSender(e.sender);
      try {
        const clean = sanitizeRects(rects, { w: l.area.width, h: l.area.height });
        if (clean.dropped) logError("glass:rects", "Invalid rectangles: " + clean.dropped);
        l.rects = clean.rects;
        if (alive(l.glass)) l.glass.webContents.send("glass:rects", l.rects);
      } catch (err) {
        logError("glass:rects", err.message);
      }
    });
  }

  return {
    sync, bind, watch, watchGlassOverlap, primary, allWindows, eachWidget, displayFor,
    isWidgetSender: (sender) => widgetSenders.has(sender),
    isWallpaper: (win) => all().some((l) => l.wallpaper === win),
    rearm: () => eachWidget(rearm),
    pin: () => all().forEach(pin),
    setHidden(hidden) {
      for (const l of all()) {
        if (l.shown && alive(l.widgets)) hidden ? l.widgets.hide() : l.widgets.showInactive();
        if (l.glassReady && alive(l.glass)) hidden ? l.glass.hide() : l.glass.showInactive();
        if (!hidden) pin(l);
      }
    },
    destroy() {
      const repaint = all().some((l) => alive(l.wallpaper));
      for (const l of all()) release(l);
      if (repaint) desktop.refreshSystemWallpaper();
    },
  };
}

module.exports = { createDesktopLayers, displayInfo, physicalDesktop, workArea };
