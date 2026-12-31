const { contextBridge, ipcRenderer, webUtils } = require("electron");

// Which window is this preload running in? Main passes --haze-role=<role> via
// webPreferences.additionalArguments. The widgets layer ("widgets") is where
// user-installed plugin code runs alongside built-ins, so it gets a REDUCED
// surface: every sensitive operation goes through the main-process broker
// (capability grant + confirmation), never a raw privileged channel. Haze's own
// UI windows (settings, top bar, dock…) keep the full raw API and are trusted
// by main. See src/main/plugin-broker.js and docs/PLUGINS.md.
const role = (process.argv.find((a) => a.startsWith("--haze-role=")) || "").slice("--haze-role=".length);
const isWidgets = role === "widgets";

const on = (channel) => (cb) => {
  const fn = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
};

// Broker helpers for the widgets layer. brokerInvoke unwraps { ok, result } and
// throws on denial (callers like ctx.save use safe() to keep the old state);
// brokerFire is fire-and-forget for void actions.
const brokerInvoke = async (action, params) => {
  const r = await ipcRenderer.invoke("plugin:broker", { action, params });
  if (r && r.ok === false) throw new Error(r.error || "действие отклонено");
  return r ? r.result : undefined;
};
const brokerFire = (action, params) => brokerInvoke(action, params).catch(() => {});

contextBridge.exposeInMainWorld("cozy", {
  getDisplays: () => ipcRenderer.invoke("displays:get"),
  onDisplays: on("displays:changed"),
  getSettings: () => ipcRenderer.invoke("settings:get"),
  setSettings: (patch) => (isWidgets ? brokerInvoke("settings:set", { patch }) : ipcRenderer.invoke("settings:set", patch)),
  // One entry of layout / sizes / scales / dateNotes (undefined removes it).
  setSettingsEntry: (map, key, value) =>
    isWidgets ? brokerInvoke("settings:entry", { map, key, value }) : ipcRenderer.invoke("settings:entry", map, key, value),
  onSettings: on("settings"),
  getTheme: () => ipcRenderer.invoke("theme:get"),
  onTheme: on("theme"),

  getMedia: () => ipcRenderer.invoke("media:get"),
  onMedia: on("media"),
  mediaCommand: (cmd) => ipcRenderer.send("media:cmd", cmd),

  getWeather: () => ipcRenderer.invoke("weather:get"),
  getWeatherError: () => ipcRenderer.invoke("weather:error"),
  refreshWeather: () => ipcRenderer.invoke("weather:refresh"),
  geocode: (q) => ipcRenderer.invoke("weather:geocode", q),
  onWeather: on("weather"),
  onWeatherError: on("weather:error"),

  onStats: on("stats"),
  getProfile: () => ipcRenderer.invoke("profile:get"),

  isPaused: () => ipcRenderer.invoke("wallpaper:paused"),
  onPaused: on("wallpaper:paused"),

  setHit: (hit) => ipcRenderer.send("widgets:hit", hit),
  widgetsReady: () => ipcRenderer.send("widgets:ready"),
  onWidgetsRearm: on("widgets:rearm"),
  openSettings: () => ipcRenderer.send("open:settings"),
  lock: () => (isWidgets ? brokerFire("system:lock", {}) : ipcRenderer.send("system:lock")),
  taskManager: () => (isWidgets ? brokerFire("system:taskmgr", {}) : ipcRenderer.send("system:taskmgr")),
  power: (action) => (isWidgets ? brokerFire("system:power", { action }) : ipcRenderer.send("system:power", action)),
  pickFile: (kind) => (isWidgets ? brokerInvoke("dialog:pick", { kind }) : ipcRenderer.invoke("dialog:pick", kind)),
  fileUrl: (p) => ipcRenderer.invoke("file:url", p),
  screenSource: () => ipcRenderer.invoke("capture:source"),
  wallpaperSample: () => ipcRenderer.invoke("wallpaper:sample"),
  openExternal: (url) => (isWidgets ? brokerFire("open:external", { url }) : ipcRenderer.send("open:external", url)),
  wallpaperThumb: () => ipcRenderer.invoke("wallpaper:thumb"),
  appInfo: () => ipcRenderer.invoke("app:info"),
  // Widget plugins (the list also arrives via on("plugins") after a rescan)
  plugins: () => ipcRenderer.invoke("plugins:list"),
  rescanPlugins: () => ipcRenderer.invoke("plugins:rescan"),
  openPluginsFolder: () => ipcRenderer.invoke("plugins:open"),
  onPlugins: on("plugins"),
  // Plugin network: universal HTTP bridge performed by main (CORS-free).
  pluginRequest: (input) => ipcRenderer.invoke("plugin:request", input),
  // Compat path for the old ctx.plugin.fetch(url)
  pluginFetch: (id, url) => ipcRenderer.invoke("plugin:fetch", id, url),
  // Privileged plugin actions relay through the isolated execution context.
  pluginRelay: (req) => ipcRenderer.invoke("plugin:relay", req),
  // Capability model: grants, metadata and the action journal (settings page).
  pluginCapabilities: () => ipcRenderer.invoke("plugin:capabilities"),
  pluginPermissions: () => ipcRenderer.invoke("plugin:permissions:get"),
  setPluginPermissions: (id, grants) => ipcRenderer.invoke("plugin:permissions:set", id, grants),
  pluginJournal: () => ipcRenderer.invoke("plugin:journal"),
  // Updates from GitHub Releases (the state also arrives via on("update"))
  getUpdate: () => ipcRenderer.invoke("update:get"),
  checkUpdate: () => ipcRenderer.invoke("update:check"),
  installUpdate: () => ipcRenderer.send("update:install"),
  onUpdate: on("update"),
  appCmd: (cmd) => ipcRenderer.send("app:cmd", cmd),
  onSettingsGoto: on("settings:goto"),
  welcomeInfo: () => ipcRenderer.invoke("welcome:info"),
  welcomeOpen: (page) => ipcRenderer.send("welcome:open", page),
  welcomeDone: () => ipcRenderer.send("welcome:done"),
  showWelcome: () => ipcRenderer.send("welcome:show"),
  windowCmd: (cmd) => ipcRenderer.send("win:cmd", cmd),
  openSystem: (uri) => (isWidgets ? brokerFire("open:system", { uri }) : ipcRenderer.send("open:system", uri)),

  // Wallpaper Engine
  weCurrent: () => ipcRenderer.invoke("we:current"),
  onWeCurrent: on("we:current"),
  weStatus: () => ipcRenderer.invoke("we:status"),
  weLibrary: () => ipcRenderer.invoke("we:library"),
  weOpen: (dir) => ipcRenderer.invoke("we:open", dir),
  weClose: () => ipcRenderer.invoke("we:close"),
  weLaunch: () => ipcRenderer.invoke("we:launch"),

  // Top bar
  getStatus: () => ipcRenderer.invoke("status:get"),
  onStatus: on("status"),
  getGaming: () => ipcRenderer.invoke("gaming:get"),
  onGaming: on("gaming"),
  statusCommand: (cmd) => ipcRenderer.send("status:cmd", cmd),
  getDesk: () => ipcRenderer.invoke("desk:get"),
  onDesk: on("desk"),
  switchDesktop: (delta) => ipcRenderer.send("desk:switch", delta),
  nextLayout: () => ipcRenderer.send("desk:next-layout"),

  // Dock
  getDockItems: () => ipcRenderer.invoke("dock:items"),
  onDockItems: on("dock:items"),
  onDockVisible: on("dock:visible"),
  dockActivate: (key) => ipcRenderer.send("dock:activate", key),
  dockMenu: (key) => ipcRenderer.send("dock:menu", key),
  dockStart: () => ipcRenderer.send("dock:start"),
  peekTaskbar: () => ipcRenderer.send("shelf:taskbar"),
  openTrayApp: (exe) => ipcRenderer.send("tray:open", exe),
  closeTrayApp: (exe, force) => ipcRenderer.send("tray:close", exe, force),
  dockRect: (rect) => ipcRenderer.send("dock:rect", rect),
  dockHit: (hit) => ipcRenderer.send("dock:hit", hit),
  onBarCovered: on("bar:covered"),
  barHit: (hit) => ipcRenderer.send("topbar:hit", hit),

  // Live glass layer
  sendGlassRects: (rects) => ipcRenderer.send("glass:rects", rects),
  onGlassRects: on("glass:rects"),
  glassReady: () => ipcRenderer.send("glass:ready"),
  onGlassFreeze: on("glass:freeze"),
  onGlassResend: on("glass:resend"),

  // Day panel: calendar, alarms, power timer
  openDayPanel: () => ipcRenderer.send("panel:open"),
  onPanelOpen: on("panel:open"),
  onAlarmRing: on("alarm:ring"),
  snoozeAlarm: (id) => (isWidgets ? brokerFire("alarm:snooze", { id }) : ipcRenderer.send("alarm:snooze", id)),
  setPowerTimer: (action, minutes) => (isWidgets ? brokerFire("power:set", { action, minutes }) : ipcRenderer.send("power:set", action, minutes)),
  cancelPowerTimer: () => (isWidgets ? brokerFire("power:cancel", {}) : ipcRenderer.send("power:cancel")),
  notify: (title, body) => (isWidgets ? brokerFire("notify", { title, body }) : ipcRenderer.send("notify", { title, body })),

  // Widgets
  focusWidgets: () => ipcRenderer.send("widgets:focus"),
  photosList: () => ipcRenderer.invoke("photos:list"),
  imagesList: (p) => ipcRenderer.invoke("images:list", p),
  appIcon: (p) => ipcRenderer.invoke("app:icon", p),
  launchApp: (p) => (isWidgets ? brokerFire("app:launch", { path: p }) : ipcRenderer.send("app:launch", p)),
  launcherActivate: (id, index) => (isWidgets ? brokerFire("launcher:activate", { id, index }) : ipcRenderer.send("launcher:activate", id, index)),
  launcherRemove: (id, index) => (isWidgets ? brokerFire("launcher:remove", { id, index }) : ipcRenderer.send("launcher:remove", id, index)),
  launcherStates: () => ipcRenderer.invoke("launcher:states"),
  onLauncherStates: on("launcher:states"),
  revealApp: (p) => (isWidgets ? brokerFire("app:reveal", { path: p }) : ipcRenderer.send("app:reveal", p)),
  openBrowser: (url) => (isWidgets ? brokerFire("browser:open", { url }) : ipcRenderer.send("browser:open", url)),
  popupMenu: (items) => ipcRenderer.invoke("menu:popup", items),
  // A dropped file's path; main also learns it (the converter may then use it).
  pathForFile: (file) => {
    const p = webUtils.getPathForFile(file);
    if (p) ipcRenderer.send("files:dropped", p);
    return p;
  },
  favicon: (host) => ipcRenderer.invoke("favicon:get", host),
  // A team logo from a feed, through main's cache (other hosts give "").
  feedImage: (url) => ipcRenderer.invoke("image:get", url),
  convertSave: (src, ext, data) => ipcRenderer.invoke("convert:save", src, ext, data),
  convertPdf: (src) => ipcRenderer.invoke("convert:pdf", src),
  convertReveal: (p) => ipcRenderer.send("convert:reveal", p),
  openPhoneFolder: (p) => ipcRenderer.send("phone:open", p),
  feed: (kind, params) => ipcRenderer.invoke("feed:get", kind, params),

  // Cozy browser toolbar
  browserCmd: (cmd, arg) => ipcRenderer.send("browser:cmd", cmd, arg),
  browserState: () => ipcRenderer.invoke("browser:state"),
  onBrowserState: on("browser:state"),
});
