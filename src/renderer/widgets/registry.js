// One place that knows every widget id: built-ins register at boot
// (builtins.js), plugins join when their module is imported (plugins.js).
// widgets.js asks the registry, never a hand-written literal.

export function createRegistry() {
  const factories = new Map(); // id → { factory, source, manifest?, error? }

  return {
    /**
     * Register a working factory. A plugin may not shadow a built-in (the
     * scanner refuses those manifests too — this is the second lock):
     * returns false, and the caller registers the plugin as broken.
     * Re-registering a plugin (hot reload, phase 2) is fine.
     */
    register(id, factory, { source = "builtin", manifest } = {}) {
      const prev = factories.get(id);
      if (prev?.source === "builtin" && source !== "builtin") return false;
      factories.set(id, { factory, source, manifest: manifest || prev?.manifest || null, error: null });
      return true;
    },
    /** A plugin that exists but can't run: its id stays known, mounting skips it. */
    registerBroken(id, manifest, error) {
      factories.set(id, { factory: null, source: "plugin", manifest: manifest || null, error });
    },
    /** Drop a plugin's registration entirely (folder deleted on disk). */
    unregister(id) {
      const prev = factories.get(id);
      if (!prev || prev.source === "builtin") return false;
      return factories.delete(id);
    },
    /** Ids of currently registered plugins — used to detect removals. */
    pluginIds: () => [...factories.entries()].filter(([, e]) => e.source === "plugin").map(([id]) => id),
    get: (id) => factories.get(id) || null,
    ids: () => [...factories.keys()],
  };
}
