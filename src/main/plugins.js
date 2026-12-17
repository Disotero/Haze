// Discovers widget plugins: folders with a manifest.json. Two roots:
//   userData/plugins  — what the user dropped in;
//   resources/plugins — extras shipped with the app (dev: $HAZE_PLUGINS).
// Only manifests are read here; the renderer imports the code itself, so a
// broken plugin costs the main process nothing.

const fs = require("node:fs");
const path = require("node:path");
const { app } = require("electron");
const { pathToFileURL } = require("node:url");
const { validateManifest, satisfies } = require("./plugins-schema");
const { DEFAULTS } = require("./settings");

// Widget ids Haze already uses (built-ins and pseudo-widgets like the sound
// strip). Snapshot at load: attachPlugins() appends plugin ids to
// DEFAULTS.widgets later, and a rescan must not mistake them for built-ins.
const RESERVED = new Set(Object.keys(DEFAULTS.widgets));

function roots() {
  const out = [path.join(app.getPath("userData"), "plugins")];
  // resourcesPath exists only in a built app; plain `node` (tests) has neither it nor HAZE_PLUGINS.
  const extra = process.env.HAZE_PLUGINS || (process.resourcesPath ? path.join(process.resourcesPath, "plugins") : null);
  if (extra) out.push(extra);
  return out;
}

/** The folder the settings page opens for the user. */
const userRoot = () => path.join(app.getPath("userData"), "plugins");

function readOne(root, name) {
  const dir = path.join(root, name);
  let raw;
  try {
    raw = fs.readFileSync(path.join(dir, "manifest.json"), "utf8");
  } catch {
    return { id: name, dir, error: "manifest.json не найден" };
  }
  const m = validateManifest(raw);
  if (m.error) return { id: name, dir, error: m.error };
  const p = { ...m.value, dir };
  if (RESERVED.has(p.id)) return { id: p.id, dir, error: `id «${p.id}» занят встроенным виджетом`, manifest: p };
  if (p.haze && !satisfies(app.getVersion(), p.haze))
    return { id: p.id, dir, error: `требует Haze ${p.haze} (сейчас ${app.getVersion()})`, manifest: p };
  if (!fs.existsSync(path.join(dir, p.entry))) return { id: p.id, dir, error: `${p.entry} не найден`, manifest: p };
  if (p.style && !fs.existsSync(path.join(dir, p.style))) return { id: p.id, dir, error: `${p.style} не найден`, manifest: p };
  p.entryUrl = pathToFileURL(path.join(dir, p.entry)).href;
  p.styleUrl = p.style ? pathToFileURL(path.join(dir, p.style)).href : null;
  // Newest file time across the whole plugin folder (recursively): hot
  // reload must react to helper modules, nested styles and assets too —
  // the plugin's module graph changes with any of its files.
  let stamp = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true, recursive: true });
  } catch {
    // unreadable folder: stamp 0, the plugin still loads by its manifest
  }
  for (const e of entries) {
    if (!e.isFile()) continue;
    try {
      stamp = Math.max(stamp, fs.statSync(path.join(e.parentPath, e.name)).mtimeMs);
    } catch {
      // a file vanished mid-scan — its stamp doesn't matter
    }
  }
  p.stamp = stamp;
  return p;
}

/** All plugins from both roots, folder name order; duplicate ids lose to the first. */
function list() {
  const out = [];
  const seen = new Set();
  const user = userRoot();
  for (const root of roots()) {
    let dirs;
    try {
      dirs = fs
        .readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      continue; // no folder yet — fine
    }
    for (const d of dirs) {
      const p = readOne(root, d.name);
      if (seen.has(p.id)) {
        // A user copy silently overrides the bundled extra of the same id.
        if (root !== user) continue;
        p.error = "id уже занят другим плагином";
      }
      seen.add(p.id);
      out.push(p);
    }
  }
  return out;
}

/**
 * Hot reload: any change under either root re-lists the plugins. Editors
 * save in several steps, so the fires collapse into one callback 300 ms
 * after the last of them. Returns stop().
 */
function watch(onChange) {
  const watchers = [];
  let timer = null;
  const fire = () => {
    clearTimeout(timer);
    timer = setTimeout(() => onChange(), 300);
  };
  for (const root of roots()) {
    try {
      watchers.push(fs.watch(root, { recursive: true }, fire));
    } catch {
      // No folder yet — nothing to watch; «Обновить» on the settings page covers it.
    }
  }
  return () => {
    clearTimeout(timer);
    for (const w of watchers) w.close();
  };
}

/** The bundled author guide lands in the user's plugins folder once; user edits are never overwritten. */
function ensureGuide() {
  try {
    if (!process.resourcesPath) return;
    const src = path.join(process.resourcesPath, "plugins", "README.md");
    const dest = path.join(userRoot(), "README.md");
    if (fs.existsSync(dest) || !fs.existsSync(src)) return;
    fs.mkdirSync(userRoot(), { recursive: true });
    fs.copyFileSync(src, dest);
  } catch {
    // A read-only folder must not block boot — the guide is a convenience.
  }
}

module.exports = { list, roots, userRoot, watch, ensureGuide };
