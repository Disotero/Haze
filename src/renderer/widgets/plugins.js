// Plugin loader for the widgets window: imports plugin modules from disk and
// registers their factories. A broken plugin never breaks the window — it is
// registered as broken and skipped at mount; its reason is shown in settings.
//
// A plugin is an ordinary widget: same factory contract, same ctx, plus a
// plugin-scoped slice (ctx.plugin) with its own live config and a save that
// touches only its own entry of the plugins map.

// One <link> per plugin stylesheet (the CSP allows file: stylesheets); kept
// per id so an edit or a removal can swap or drop it.
const styleLinks = new Map(); // id → <link>

function swapStyle(p) {
  styleLinks.get(p.id)?.remove();
  styleLinks.delete(p.id);
  if (p.styleUrl) {
    const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: p.styleUrl });
    document.head.append(link);
    styleLinks.set(p.id, link);
  }
}

/**
 * Imports plugin modules and registers their factories. First call (boot):
 * everything loads. With `reload` (hot reload): only plugins whose `stamp`
 * changed — the rest keep their live module; styles and broken states follow
 * the fresh list. Returns the ids the window should remount.
 */
export async function loadPlugins(registry, installed, { reload = false } = {}) {
  const touched = [];
  const bust = `?t=${Date.now()}`;
  for (const p of installed || []) {
    const prev = registry.get(p.id);
    if (reload && !p.error && prev?.factory && prev?.manifest?.stamp === p.stamp) continue; // untouched: keep it
    touched.push(p.id);
    if (p.error) {
      registry.registerBroken(p.id, p, new Error(p.error));
      console.error(`[plugin ${p.id}] ${p.error}`);
      continue;
    }
    try {
      // The query busts the module cache of an edited file; the plugin's own
      // relative imports resolve against this URL and stay consistent.
      const mod = await import(p.entryUrl + (reload ? bust : ""));
      if (typeof mod.default !== "function") throw new Error("фабрика не найдена: нужен export default function (ctx)");
      const ok = registry.register(p.id, (ctx) => mod.default(pluginCtx(ctx, p)), { source: "plugin", manifest: p });
      if (!ok) {
        registry.registerBroken(p.id, p, new Error("id занят встроенным виджетом"));
        continue;
      }
      swapStyle(p);
    } catch (e) {
      registry.registerBroken(p.id, p, e);
      console.error(`[plugin ${p.id}] не загрузился:`, e);
    }
  }
  for (const [id, link] of styleLinks) if (!(installed || []).some((p) => p.id === id)) (styleLinks.delete(id), link.remove());
  return touched;
}

/**
 * The plugin sees the shared ctx plus its own slice. The shared part must
 * stay LIVE: ctx carries getters (s, weather, profile…), so the slice is
 * attached to a delegate (Object.create), never spread — a spread would
 * snapshot every getter once and the plugin would read stale state forever.
 */
function pluginCtx(ctx, p) {
  const c = Object.create(ctx);
  const id = p.id;
  const cfgOf = (s) => s.plugins?.[id] || {};
  c.plugin = {
    id,
    version: p.version || "",
    api: 1, // plugin contract version (see docs/PLUGINS.md)
    get cfg() {
      return cfgOf(ctx.s);
    },
    /** Writes one entry of the plugins map: other plugins' keys are never clobbered. */
    setCfg(patch) {
      return ctx.saveEntry("plugins", id, { ...cfgOf(ctx.s), ...patch });
    },
    /**
     * Network, only for hosts this plugin declared in manifest.json ("hosts").
     * Main fetches and checks everything; returns { body, cached, at } or
     * throws with a readable reason (no whitelist, off-list host, rate limit).
     */
    fetch(url) {
      return window.cozy.pluginFetch(id, url);
    },
  };
  return c;
}
