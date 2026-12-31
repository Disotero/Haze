// The API broker: the single privileged path for widget plugins. A plugin
// asks for an action; the broker checks the capability grant IN THE MAIN
// PROCESS, asks the user to confirm sensitive actions, performs the action via
// the injected executor (the same main-side logic the raw IPC handlers use),
// and records every decision in a journal.
//
// Why a broker and not raw IPC: plugin code shares the widgets renderer with
// built-ins, so a renderer-supplied identity can be forged. The broker therefore
// never trusts a "builtin" flag from the widgets window when plugins are enabled
// (see handle() below), and the raw sensitive handlers in main.js reject the
// widgets window outright. Direct-IPC bypass is closed on both ends.
//
// Pure policy: every side effect (settings read, dialog, execution, journal,
// clock) is injected, so `node --test` drives it without Electron.

const {
  capabilityForAction,
  isSensitiveAction,
  grantsFor,
  describeAction,
} = require("./plugin-capabilities");

// Settings maps a widget may write benignly (its own arrangement/data). Writing
// these is not a privileged "settings" action, so built-in layout saves never
// nag for confirmation even while plugins are enabled.
const BENIGN_ENTRY_MAPS = new Set(["layout", "sizes", "scales", "dateNotes", "plugins", "widgetDisplays"]);
// Top-level settings keys that affect the system / whole app. A settings:set
// patch touching any of these is sensitive; anything else is benign widget data.
const SYSTEM_SETTINGS_KEYS = new Set(["autostart", "hideTaskbar", "hideDesktopIcons", "dnd", "gameMode", "wallpaper", "displayMode"]);

/**
 * Whether a BUILTIN call (no pluginId) from the widgets layer needs confirmation
 * when plugins are enabled. Benign widget data writes never do; system-affecting
 * actions always do. Plugin calls use isSensitiveAction() instead (stricter).
 */
function builtinSensitive(action, params) {
  if (!isSensitiveAction(action)) return false;
  if (action === "settings:entry") return !BENIGN_ENTRY_MAPS.has(params?.map);
  if (action === "settings:set") {
    const patch = params?.patch;
    if (!patch || typeof patch !== "object") return true;
    return Object.keys(patch).some((k) => SYSTEM_SETTINGS_KEYS.has(k));
  }
  return true;
}

const ok = (result) => ({ ok: true, result });
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

/**
 * Main-side sender authorization for "plugin:broker". A plugin-attributed call
 * (pluginId present) MUST originate from the isolated execution context — the
 * widgets renderer cannot forge it. Builtin calls (no pluginId) may come from
 * the widgets preload or Haze's trusted UI windows. This is the check that
 * closes the direct-IPC bypass: a plugin calling the broker channel straight
 * from the widgets layer with a pluginId is refused here, in main.
 */
function brokerSenderAllowed(fromContext, hasPluginId) {
  return !hasPluginId || Boolean(fromContext);
}

/**
 * deps:
 *   getSettings()            → current settings object (live; revocation reads it)
 *   getPlugin(id)            → manifest { id, name, error? } or null
 *   isPluginEnabled(id)      → bool (settings.widgets[id])
 *   anyPluginEnabled()       → bool (any plugin widget switched on)
 *   isTrustedSender(sender)  → bool (a Haze UI window, not the widgets layer)
 *   confirm(req)             → Promise<boolean> (user dialog; false = deny)
 *   execute(action, params)  → Promise<result> (main-side effect)
 *   journal(entry)           → record one decision
 *   now()                    → epoch ms (injectable for tests)
 */
function createBroker(deps) {
  const {
    getSettings,
    getPlugin,
    isPluginEnabled,
    anyPluginEnabled,
    isTrustedSender,
    confirm,
    execute,
    journal,
    now = () => Date.now(),
  } = deps;

  const record = (entry) => {
    try {
      journal({ at: now(), ...entry });
    } catch {
      // A broken journal must never block or crash a decision.
    }
  };

  /**
   * Handle one broker request. `request` = { action, params?, pluginId? }.
   * `sender` is the calling webContents (used only for the builtin trust check).
   * Returns { ok, result } or { ok:false, error, denied?, revoked? }.
   */
  async function handle(request, sender) {
    if (!request || typeof request !== "object" || Array.isArray(request)) {
      return fail("plugin:broker: ожидается объект { action, params?, pluginId? }");
    }
    const action = request.action;
    const params = request.params && typeof request.params === "object" ? request.params : {};
    const pluginId = typeof request.pluginId === "string" && request.pluginId ? request.pluginId : null;

    const cap = capabilityForAction(action);
    if (!cap) {
      record({ pluginId, action: String(action), decision: "error", error: "неизвестное действие" });
      return fail(`plugin:broker: неизвестное действие «${String(action)}»`);
    }
    const summary = describeAction(action, params);

    // ── Plugin caller: capability grant + per-action confirmation ──────────
    if (pluginId) {
      const plugin = getPlugin(pluginId);
      if (!plugin || plugin.error) {
        record({ pluginId, action, summary, decision: "error", error: "плагин не найден" });
        return fail(`plugin:broker: плагин «${pluginId}» не найден или сломан`);
      }
      if (!isPluginEnabled(pluginId)) {
        record({ pluginId, pluginName: plugin.name, action, summary, decision: "revoked", error: "плагин выключен" });
        return fail(`plugin:broker: плагин «${plugin.name}» выключен`, { revoked: true });
      }
      // A plugin writing its OWN config slice is always allowed (benign, and
      // how ctx.plugin.setCfg works); it is not a privileged settings write,
      // so it needs neither the settings grant nor a confirmation.
      const ownCfg = action === "settings:entry" && params.map === "plugins" && params.key === pluginId;
      const grants = grantsFor(getSettings(), pluginId);
      if (!ownCfg && !grants[cap]) {
        record({ pluginId, pluginName: plugin.name, action, summary, decision: "denied", error: `нет разрешения «${cap}»` });
        return fail(`plugin:broker: у плагина «${plugin.name}» нет разрешения «${cap}». Включите его в настройках → Плагины.`, { denied: true });
      }
      if (!ownCfg && isSensitiveAction(action)) {
        let allowed;
        try {
          allowed = await confirm({ pluginId, pluginName: plugin.name, action, summary, params });
        } catch (e) {
          record({ pluginId, pluginName: plugin.name, action, summary, decision: "error", error: `диалог: ${e.message}` });
          return fail(`plugin:broker: не удалось показать подтверждение: ${e.message}`);
        }
        if (!allowed) {
          record({ pluginId, pluginName: plugin.name, action, summary, decision: "denied", error: "отклонено пользователем" });
          return fail("plugin:broker: действие отклонено пользователем", { denied: true });
        }
      }
      try {
        const result = await execute(action, params, { pluginId });
        record({ pluginId, pluginName: plugin.name, action, summary, decision: "allowed" });
        return ok(result);
      } catch (e) {
        record({ pluginId, pluginName: plugin.name, action, summary, decision: "error", error: e.message });
        return fail(`plugin:broker: ${e.message}`);
      }
    }

    // ── Builtin caller (no pluginId) ───────────────────────────────────────
    // Trusted Haze UI windows (settings, top bar, dock…) act directly. The
    // widgets layer is only trusted while NO plugin is enabled: with plugins
    // present a plugin could impersonate a builtin call, so sensitive builtin
    // actions from the widgets layer then require confirmation too.
    const trusted = isTrustedSender(sender);
    if (!trusted && anyPluginEnabled() && builtinSensitive(action, params)) {
      let allowed;
      try {
        allowed = await confirm({ pluginId: null, pluginName: "Виджет Haze", action, summary, params });
      } catch (e) {
        record({ pluginId: null, action, summary, decision: "error", error: `диалог: ${e.message}` });
        return fail(`plugin:broker: не удалось показать подтверждение: ${e.message}`);
      }
      if (!allowed) {
        record({ pluginId: null, action, summary, decision: "denied", error: "отклонено пользователем" });
        return fail("plugin:broker: действие отклонено пользователем", { denied: true });
      }
    }
    try {
      const result = await execute(action, params, { pluginId: null });
      record({ pluginId: null, action, summary, decision: trusted ? "builtin" : "allowed" });
      return ok(result);
    } catch (e) {
      record({ pluginId: null, action, summary, decision: "error", error: e.message });
      return fail(`plugin:broker: ${e.message}`);
    }
  }

  return { handle };
}

module.exports = { createBroker, builtinSensitive, brokerSenderAllowed, BENIGN_ENTRY_MAPS, SYSTEM_SETTINGS_KEYS };
