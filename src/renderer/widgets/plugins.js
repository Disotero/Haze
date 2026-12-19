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
  if (reload) {
    // Plugins whose folder disappeared from disk: unregister the factory
    // and drop the styles — the caller unmounts the widget itself.
    const ids = new Set((installed || []).map((p) => p.id));
    for (const id of registry.pluginIds()) {
      if (!ids.has(id)) {
        registry.unregister(id);
        touched.push(id);
        console.log(`[plugin ${id}] удалён с диска`);
      }
    }
  }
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
  // Relay one action through main into the isolated execution context, bound
  // to THIS plugin id, and unwrap the broker's { ok, result } envelope. A
  // denial/revocation/error rejects with a readable message the plugin can show.
  const relay = (action, params) =>
    window.cozy.pluginRelay({ pluginId: id, action, params }).then((r) => {
      if (!r || r.ok === false) throw new Error((r && r.error) || "действие отклонено");
      return r.result;
    });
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
     * Universal HTTP request performed by main (no CORS restrictions, no
     * host lists — the plugin owns its traffic). Goes through the capability
     * broker (the `network` grant, on by default) via the isolated execution
     * context. Returns a real fetch-like Response: .ok, .status, .headers.get(),
     * .json()/.text()/.arrayBuffer(). HTTP errors (401/404/500…) come back as
     * normal responses; only transport failures (DNS, timeout) reject.
     * options: { method, headers, body (string | bytes), timeout (ms) }.
     */
    request(url, options = {}) {
      return relay("plugin:request", { url, ...options }).then((b) => {
        const response = new Response(b.buffer, { status: b.status, statusText: b.statusText, headers: b.headers });
        Object.defineProperty(response, "url", { value: b.url });
        return response;
      });
    },
    /**
     * Compat: plain GET returning { body, cached: false, at }. Built on the
     * same brokered bridge as request(); new code should prefer request().
     */
    fetch(url) {
      return relay("plugin:fetch", { url });
    },
    /**
     * Request a privileged action through the API broker. Main checks the
     * plugin's capability grant and, for sensitive actions, shows the user a
     * confirmation dialog (plugin name, action, parameters) before performing
     * it. Resolves with the action's result; rejects if the grant is missing,
     * the user denies, or the action fails. See docs/PLUGINS.md for the action
     * vocabulary and the capability each one needs.
     */
    action(action, params = {}) {
      return relay(action, params);
    },
    // Convenience wrappers over action() for the common sensitive operations.
    pickFile: (kind) => relay("dialog:pick", { kind }),
    launch: (path) => relay("app:launch", { path }),
    openExternal: (url) => relay("open:external", { url }),
    notify: (title, body) => relay("notify", { title, body }),
  };
  return c;
}
