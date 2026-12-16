// Auto-update from GitHub Releases (electron-updater + the NSIS installer).
// Checks run on the shared poller timer (so "weak PC" slows them down too)
// and from the settings page; the download starts on its own, installing
// waits for an explicit click in the settings — "Перезапустить и обновить" —
// and otherwise happens quietly when the app quits. Nothing replaces the
// app mid-session by itself.
//
// Only the pure version helpers live at the top: this file is also imported
// by `node --test`, where the Electron packages are not loaded.

/** "v1.2.3", "0.2", "1.2.3-beta.4" → [1, 2, 3]; missing parts are 0. */
function parseVersion(v) {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(v || "").trim());
  return m ? [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)] : [0, 0, 0];
}

/**
 * True when the release version `a` is strictly newer than the running `b`.
 * A prerelease compares by its base numbers (1.2.3-beta reads as 1.2.3):
 * electron-updater does the real semver work, this is the sanity filter and
 * the "what's on offer" display.
 */
function isNewer(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

function createUpdater({ broadcast, logError, isGaming = () => false, firstCheckMs = 3 * 60 * 1000 } = {}) {
  // electron-updater itself is loaded lazily: creating the module must not
  // need the package (tests build this factory without it).
  let autoUpdater = null;
  let version = "";
  let firstCheck = null;
  let lastCheck = 0;
  let state = { supported: false, status: "idle", version: null, percent: 0, error: null };

  const setState = (patch) => {
    state = { ...state, ...patch };
    broadcast("update", state);
  };

  /** Wire electron-updater events into one flat state for the settings page. */
  function load() {
    const { app } = require("electron");
    const { autoUpdater: au } = require("electron-updater");
    version = app.getVersion();
    state.supported = Boolean(app.isPackaged); // a dev run has no update feed
    au.autoDownload = true;
    au.autoInstallOnAppQuit = true; // clicked or not, the update lands on quit
    au.on("checking-for-update", () => setState({ status: "checking", error: null }));
    au.on("update-not-available", () => setState({ status: "none", version: null, percent: 0 }));
    au.on("update-available", (info) => {
      // electron-updater compares versions too; the extra check keeps a
      // same-version re-release from showing up as an update.
      if (isNewer(info?.version, version)) setState({ status: "downloading", version: info.version, percent: 0 });
      else setState({ status: "none", version: null, percent: 0 });
    });
    au.on("download-progress", (p) => {
      const percent = Math.round(p.percent || 0);
      if (percent !== state.percent) setState({ status: "downloading", percent });
    });
    au.on("update-downloaded", (info) => setState({ status: "downloaded", version: info?.version || state.version, percent: 100 }));
    au.on("error", (e) => {
      // One failed check (no network) is not an incident: the timer retries.
      logError("updater", e);
      setState({ status: "error", error: String(e?.message || e) });
    });
    autoUpdater = au;
  }

  /** One check. `manual` is the settings-page button: it may run in a game. */
  async function check({ manual = false } = {}) {
    if (!autoUpdater) load();
    if (!state.supported) return state;
    const throttled = manual && Date.now() - lastCheck < 30000;
    const skip = throttled || (!manual && isGaming()) || state.status === "checking" || state.status === "downloading";
    if (skip) return state;
    lastCheck = Date.now();
    setState({ status: "checking", error: null });
    try {
      await autoUpdater.checkForUpdates();
    } catch {
      // The "error" event above already reported it; this only keeps the
      // rejection from becoming an unhandled one.
    }
    return state;
  }

  /** Quit, run the installer quietly, start Haze again. Only once it's on disk. */
  function install() {
    if (state.status !== "downloaded") return false;
    autoUpdater.quitAndInstall(true, true);
    return true;
  }

  function start() {
    load();
    // The first check waits a few minutes: don't fight the login for bandwidth.
    firstCheck = setTimeout(() => check(), firstCheckMs);
  }

  function stop() {
    clearTimeout(firstCheck);
  }

  return { start, stop, check, install, state: () => state };
}

module.exports = { createUpdater, isNewer, parseVersion };
