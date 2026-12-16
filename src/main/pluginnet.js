// Outbound network for widget plugins: main fetches, the renderer never does
// (its CSP still has connect-src 'none'). A plugin may only reach hosts its
// manifest declares ("hosts"), over https, with a per-plugin rate limit on
// real passes, a size cap, a timeout and a small on-disk cache with TTL.
// No redirects, no cookies sent, no code downloads — this channel is for
// JSON/text APIs.
//
// The whitelist comes from the plugin's own manifest, resolved in main.js —
// never from the renderer's word. Pure helpers (hostAllowed, freshness) are
// importable from `node --test`; the rest is injectable (now, fetchImpl).

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

/** True when hostname equals a declared host or is a subdomain of one. */
function hostAllowed(hostname, hosts) {
  const h = String(hostname || "").toLowerCase();
  return (hosts || []).some((d) => h === String(d).toLowerCase() || h.endsWith(`.${String(d).toLowerCase()}`));
}

function createPluginNet({
  logError,
  cacheDir,
  now = Date.now,
  ttlMs = 5 * 60 * 1000,
  limitMs = 60 * 1000,
  maxBytes = 256 * 1024,
  timeoutMs = 10 * 1000,
  cacheEntries = 20,
  fetchImpl,
} = {}) {
  const lastPass = new Map(); // pluginId → ms of the last real network pass

  const loadCache = (id) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(cacheDir(), `${id}.json`), "utf8"));
    } catch {
      return {};
    }
  };
  const saveCache = (id, data) => {
    try {
      fs.mkdirSync(cacheDir(), { recursive: true });
      fs.writeFileSync(path.join(cacheDir(), `${id}.json`), JSON.stringify(data));
    } catch (e) {
      logError("pluginnet cache", e);
    }
  };

  /**
   * Fetch for one plugin. `hosts` is its manifest declaration; a plugin
   * without it has no network at all. Cache hits skip the rate limit —
   * a plugin polling once a minute with a 5-minute TTL hits the network
   * once per five.
   */
  async function fetch(pluginId, hosts, url) {
    if (typeof url !== "string" || !url.trim()) throw new Error("plugin:fetch: пустой адрес");
    let u;
    try {
      u = new URL(url);
    } catch {
      throw new Error("plugin:fetch: адрес не читается");
    }
    if (u.protocol !== "https:") throw new Error("plugin:fetch: только https");
    if (!Array.isArray(hosts) || !hosts.length)
      throw new Error("plugin:fetch: у плагина нет сети — добавь hosts в manifest.json");
    if (!hostAllowed(u.hostname, hosts)) throw new Error(`plugin:fetch: ${u.hostname} не в списке сайтов плагина`);

    const hash = crypto.createHash("sha1").update(u.href).digest("hex");
    const cache = loadCache(pluginId);
    const hit = cache[hash];
    if (hit && now() - hit.at < ttlMs) return { body: hit.body, cached: true, at: hit.at };

    const last = lastPass.get(pluginId) || 0;
    if (now() - last < limitMs) throw new Error("plugin:fetch: не чаще раза в минуту");
    lastPass.set(pluginId, now());

    // Electron's net (loaded lazily: tests inject fetchImpl instead).
    // In-memory session, no cookies, redirects refused: the declared host
    // is the whole world of this request.
    const doFetch = fetchImpl || ((href, init) => require("electron").net.fetch(href, { partition: "pluginnet", useSessionCookies: false, ...init }));
    const res = await doFetch(u.href, { signal: AbortSignal.timeout(timeoutMs), redirect: "error", headers: { accept: "application/json, text/plain, */*" } });
    if (!res.ok) throw new Error(`plugin:fetch: HTTP ${res.status}`);
    if (Number(res.headers?.get?.("content-length") || 0) > maxBytes) throw new Error("plugin:fetch: ответ больше 256 КБ");
    let body = "";
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > maxBytes) throw new Error("plugin:fetch: ответ больше 256 КБ");
      body += Buffer.from(chunk).toString("utf8");
    }

    cache[hash] = { at: now(), url: u.href, body };
    const fresh = Object.entries(cache)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, cacheEntries);
    saveCache(pluginId, Object.fromEntries(fresh));
    return { body, cached: false, at: now() };
  }

  return { fetch };
}

module.exports = { createPluginNet, hostAllowed };
