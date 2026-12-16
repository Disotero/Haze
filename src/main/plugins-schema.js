// Manifest validation for widget plugins — pure checks, importable from
// `node --test` without Electron (see test/plugins.test.js).
//
// A manifest is the plugin's source of truth: name, icon, defaults and the
// declaration of its settings rows live here, never hardcoded in Haze.

const ID_RE = /^[a-z][a-z0-9-]{1,32}$/;
// Only a bare file name inside the plugin's folder: no paths, no URLs, no
// traversal — the entry and style are resolved against the plugin dir alone.
const ENTRY_RE = /^[\w.-]{1,64}\.js$/;
const STYLE_RE = /^[\w.-]{1,64}\.css$/;
// A bare hostname for "hosts" (the plugin's network whitelist): no scheme,
// no path, no wildcards — exact names, subdomains of them are allowed.
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

const parseVersion = (v) =>
  String(v || "0")
    .split(/[^\d]/)
    .map(Number)
    .slice(0, 3)
    .map((n) => n || 0);

function cmpVersion(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

/** Ranges: ">=0.2" | "<=1" | "0.2.0" (exact). Nothing fancier yet. */
function satisfies(ver, range) {
  const m = /^(>=|<=)?\s*([\d.]+)$/.exec(String(range || "").trim());
  if (!m) return false;
  const c = cmpVersion(parseVersion(ver), parseVersion(m[2]));
  return m[1] === ">=" ? c >= 0 : m[1] === "<=" ? c <= 0 : c === 0;
}

function validateManifest(text) {
  let m;
  try {
    m = JSON.parse(text);
  } catch (e) {
    return { error: `manifest.json не читается: ${e.message}` };
  }
  if (!m || typeof m !== "object" || Array.isArray(m)) return { error: "manifest.json должен содержать объект" };
  if (!ID_RE.test(m.id || "")) return { error: "id: латиница в нижнем регистре, цифры и «-», 2–33 знака" };
  if (typeof m.name !== "string" || !m.name.trim()) return { error: "name: обязательное название" };
  if (typeof m.version !== "string" || !/^\d+(\.\d+){0,2}$/.test(m.version)) return { error: "version: обязательная, вида x.y.z" };
  if (m.entry != null && !ENTRY_RE.test(m.entry)) return { error: "entry: только имя .js-файла внутри папки плагина" };
  if (m.style != null && !STYLE_RE.test(m.style)) return { error: "style: только имя .css-файла внутри папки" };
  if (m.defaults != null && (typeof m.defaults !== "object" || Array.isArray(m.defaults)))
    return { error: "defaults: объект со значениями по умолчанию" };
  if (m.settings != null && !Array.isArray(m.settings)) return { error: "settings: массив описаний строк" };
  if (m.haze != null && !/^(>=|<=)?\s*[\d.]+$/.test(String(m.haze))) return { error: 'haze: диапазон версий, например ">=0.2"' };
  if (m.icon != null && typeof m.icon !== "string") return { error: "icon: строка-символ для списка настроек" };
  if (m.hosts != null && (!Array.isArray(m.hosts) || m.hosts.length > 8 || !m.hosts.every((h) => typeof h === "string" && HOST_RE.test(h))))
    return { error: 'hosts: массив имён сайтов (до 8) без схемы, например ["api.example.com"] — это вся сеть плагина' };
  return { value: { ...m, entry: m.entry || "main.js" } };
}

module.exports = { validateManifest, satisfies, parseVersion, cmpVersion, ID_RE };
