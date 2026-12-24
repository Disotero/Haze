// Formal capability model for widget plugins. Pure data + checks, importable
// from `node --test` without Electron (see test/plugin-capabilities.test.js).
//
// A capability is a coarse grant the user gives to ONE plugin, stored in
// settings.pluginPermissions.<id>. The broker (plugin-broker.js) checks the
// grant in the MAIN process before any privileged action; the renderer UI is
// only a convenience, never the enforcement point.
//
// Backward compatibility: `network` defaults to ON so existing benign
// network-only widgets (examples/plugins/net-test) keep working untouched.
// Every sensitive capability defaults to OFF and needs an explicit grant plus
// a per-action confirmation. The open plugin model is preserved: network is
// still unrestricted (the user owns what a plugin talks to, docs/PLUGINS.md).

const CAPABILITIES = {
  network: {
    label: "Сеть",
    description: "HTTP-запросы через мост Haze (без CORS) и прямой fetch/WebSocket из плагина.",
    default: true,
    sensitive: false,
  },
  dialogs: {
    label: "Файловые диалоги",
    description: "Открывать диалоги выбора файлов и папок.",
    default: false,
    sensitive: true,
  },
  launch: {
    label: "Запуск программ",
    description: "Запускать и показывать в проводнике программы, управлять плитками лаунчера.",
    default: false,
    sensitive: true,
  },
  system: {
    label: "Системные действия",
    description: "Блокировка, диспетчер задач, питание (сон/завершение/перезагрузка), таймеры питания, системные страницы.",
    default: false,
    sensitive: true,
  },
  external: {
    label: "Открытие ссылок",
    description: "Открывать внешние ссылки и сайты во встроенном браузере.",
    default: false,
    sensitive: true,
  },
  notify: {
    label: "Уведомления",
    description: "Показывать системные уведомления.",
    default: false,
    sensitive: true,
  },
  localdb: {
    label: "Локальные базы (Moneta, KnigaY)",
    description:
      "Читать категории и записывать быстрые операции в локальную базу Moneta, добавлять карточки в библиотеку KnigaY. Файлы только этих двух баз, схема проверяется при каждом обращении.",
    default: false,
    sensitive: false,
  },
  settings: {
    label: "Изменение настроек",
    description: "Менять общие настройки Haze (обои, автозапуск и прочее). Свои настройки плагин меняет всегда.",
    default: false,
    sensitive: true,
  },
};

const CAPABILITY_NAMES = Object.keys(CAPABILITIES);

/**
 * Broker action vocabulary → capability. The action names intentionally match
 * the existing IPC channels so the broker reuses the same main-side logic
 * instead of building a parallel system. `sensitive` actions always ask the
 * user for confirmation (after the capability grant is checked).
 */
const ACTIONS = {
  "plugin:request": { cap: "network", sensitive: false },
  "plugin:fetch": { cap: "network", sensitive: false },
  "dialog:pick": { cap: "dialogs", sensitive: true },
  "app:launch": { cap: "launch", sensitive: true },
  "app:reveal": { cap: "launch", sensitive: true },
  "launcher:activate": { cap: "launch", sensitive: true },
  "launcher:remove": { cap: "launch", sensitive: true },
  "system:lock": { cap: "system", sensitive: true },
  "system:taskmgr": { cap: "system", sensitive: true },
  "system:power": { cap: "system", sensitive: true },
  "power:set": { cap: "system", sensitive: true },
  "power:cancel": { cap: "system", sensitive: true },
  "alarm:snooze": { cap: "system", sensitive: true },
  "open:system": { cap: "system", sensitive: true },
  "open:external": { cap: "external", sensitive: true },
  "browser:open": { cap: "external", sensitive: true },
  notify: { cap: "notify", sensitive: true },
  "quickdb:status": { cap: "localdb", sensitive: false },
  "quickdb:categories": { cap: "localdb", sensitive: false },
  "quickdb:accounts": { cap: "localdb", sensitive: false },
  "quickadd:moneta": { cap: "localdb", sensitive: false },
  "quickadd:knigay": { cap: "localdb", sensitive: false },
  "settings:set": { cap: "settings", sensitive: true },
  "settings:entry": { cap: "settings", sensitive: true },
};

/** A fresh grant set: network on (open model), everything sensitive off. */
function defaultGrants() {
  const out = {};
  for (const name of CAPABILITY_NAMES) out[name] = CAPABILITIES[name].default;
  return out;
}

/** Coerce arbitrary stored data to a clean boolean grant set (unknown keys dropped). */
function normalizeGrants(value) {
  const out = defaultGrants();
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const name of CAPABILITY_NAMES) {
      if (Object.hasOwn(value, name)) out[name] = Boolean(value[name]);
    }
  }
  return out;
}

/** The capability an action needs, or null for an unknown action. */
function capabilityForAction(action) {
  return ACTIONS[action]?.cap ?? null;
}

function isSensitiveAction(action) {
  return Boolean(ACTIONS[action]?.sensitive);
}

/** Live grants for a plugin: stored values merged over the defaults. */
function grantsFor(settings, pluginId) {
  return normalizeGrants(settings?.pluginPermissions?.[pluginId]);
}

/**
 * Validate a manifest's optional `permissions` declaration. It only REQUESTS
 * capabilities (shown in the settings UI); it never grants them. Returns
 * { value } with the known names, or { error } for a malformed declaration.
 */
function validatePermissions(value) {
  if (value == null) return { value: [] };
  if (!Array.isArray(value)) return { error: "permissions: массив названий возможностей" };
  const out = [];
  for (const p of value) {
    if (typeof p !== "string" || !Object.hasOwn(CAPABILITIES, p)) {
      return { error: `permissions: неизвестная возможность «${String(p)}» (доступны: ${CAPABILITY_NAMES.join(", ")})` };
    }
    if (!out.includes(p)) out.push(p);
  }
  return { value: out };
}

const clip = (v, n = 160) => {
  const s = typeof v === "string" ? v : v == null ? "" : JSON.stringify(v);
  return s.length > n ? s.slice(0, n) + "…" : s;
};

/**
 * A short, human-readable Russian description of an action for the
 * confirmation dialog and the journal. Never throws on malformed params.
 */
function describeAction(action, params = {}) {
  const p = params && typeof params === "object" ? params : {};
  switch (action) {
    case "plugin:request":
    case "plugin:fetch":
      return `Сетевой запрос: ${clip(p.url)}`;
    case "dialog:pick":
      return `Диалог выбора файла (${clip(p.kind || "файл")})`;
    case "app:launch":
      return `Запуск программы: ${clip(p.path)}`;
    case "app:reveal":
      return `Показать в проводнике: ${clip(p.path)}`;
    case "launcher:activate":
      return `Активировать плитку лаунчера №${clip(p.index)}`;
    case "launcher:remove":
      return `Удалить плитку лаунчера №${clip(p.index)}`;
    case "system:lock":
      return "Заблокировать рабочий стол";
    case "system:taskmgr":
      return "Открыть диспетчер задач";
    case "system:power": {
      const names = { sleep: "сон", shutdown: "завершение работы", restart: "перезагрузка", signout: "выход из системы" };
      return `Питание: ${names[p.action] || clip(p.action)}`;
    }
    case "power:set":
      return `Таймер питания: ${clip(p.action)} через ${clip(p.minutes)} мин`;
    case "power:cancel":
      return "Отменить таймер питания";
    case "alarm:snooze":
      return `Отложить будильник ${clip(p.id)}`;
    case "open:system":
      return `Открыть системную страницу: ${clip(p.uri)}`;
    case "open:external":
      return `Открыть внешнюю ссылку: ${clip(p.url)}`;
    case "browser:open":
      return `Открыть сайт во встроенном браузере: ${clip(p.url)}`;
    case "notify":
      return `Уведомление: ${clip(p.title)}`;
    case "quickdb:status":
      return `Проверка баз Moneta/KnigaY (${clip(p.target || "all")})`;
    case "quickdb:categories":
      return `Чтение категорий Moneta (${clip(p.type || "все")})`;
    case "quickdb:accounts":
      return "Чтение счетов Moneta";
    case "quickadd:moneta":
      return `Быстрая операция Moneta: ${clip(p.type)} на ${clip(p.amount)} ₽`;
    case "quickadd:knigay":
      return `Быстрое добавление в KnigaY: «${clip(p.title)}»`;
    case "settings:set":
      return `Изменение настроек Haze (${Object.keys(p.patch || {}).join(", ") || "патч"})`;
    case "settings:entry":
      return `Изменение настройки «${clip(p.map)}.${clip(p.key)}»`;
    default:
      return clip(action);
  }
}

module.exports = {
  CAPABILITIES,
  CAPABILITY_NAMES,
  ACTIONS,
  defaultGrants,
  normalizeGrants,
  capabilityForAction,
  isSensitiveAction,
  grantsFor,
  validatePermissions,
  describeAction,
};
