# Виджеты как подключаемые модули

> Статус: предложение, черновик плана. Приложение к issue.
> Обсуждаемо до последней буквы: названия (`plugins` vs `modules`), места хранения, состав фаз — всё можно менять.

---

## 1. Коротко

Сегодня виджет — это функция-фабрика в одном из модулей `src/renderer/widgets/`, прописанная руками сразу в шести местах кода (реестр `FACTORIES`, каталог `WIDGETS`, дефолты `DEFAULTS.widgets`, иконки, настройки, CSS). Предлагаю добавить второй способ: **виджет-плагин — папка в `%APPDATA%\Haze\plugins`**, которую Haze находит сам.

Плагин использует **тот же контракт фабрики**, что и встроенные виджеты (`{ el, update, destroy }` + `ctx`), поэтому бесплатно получает всё, что имеют встроенные: перетаскивание с магнитами, масштаб уголком и Ctrl+колесо, матовое стекло с размытием под карточкой, хит-тест кликов, тему, контекстное меню и страницу в настройках.

Ключевые решения:

- **Один реестр.** Литерал `FACTORIES` в `widgets.js` превращается в модуль-реестр; встроенные виджеты регистрируются там же, где и плагины. Никаких вторых путей кода.
- **Манифест — источник правды о плагине.** Название, описание, иконка, дефолты настроек и декларация строк настроек живут в `manifest.json`; главное и окно настроек читают их, а не хардкод.
- **Сеть — только через мост.** CSP окна виджетов уже запрещает запросы из рендерера (`connect-src 'none'`); плагины не исключение. Свои сетевые возможности (фаза 3, опционально) — только через главный процесс с белым списком хостов, как уже сделано для `feed`/`feedImage`.
- **Безопасность по умолчанию.** Плагин — локальная папка, установленная руками. Haze ничего не скачивает и не устанавливает сам.

---

## 2. Как виджеты устроены сейчас

Этот раздел — подробная карта текущей реализации. Он нужен, чтобы (а) читатель issue понимал, что менять, и (б) раздел спецификации плагина опирался на факты, а не на догадки.

### 2.1. Окно и загрузка

Все виджеты живут в одном прозрачном окне без рамок: `src/renderer/widgets/index.html`. Страница состоит из трёх элементов:

```html
<div id="backdrop"></div>  <!-- низкое разрешение обоев, размытое; клипается под карточки -->
<div id="board"></div>     <!-- доска, на которой лежат виджеты -->
<script type="module" src="widgets.js"></script>
```

CSP страницы: `default-src 'self' file: data:; style-src 'self' 'unsafe-inline' file:; script-src 'self' file:; connect-src 'none'`. Два следствия, важные для плагинов: скрипты и стили можно грузить с диска (`file:`), а **сеть из рендерера запрещена в принципе** — все запросы ходят из главного процесса.

`widgets.js` — «сборочный цех»: грузит настройки, строит `ctx`, монтирует виджеты, раскладывает их и подключает живые данные:

```
boot:  bootSettings() → ctx → mountAll() → placeAll() → cozy.widgetsReady()
live:  onSettings/onWeather/onMedia/onStatus/onStats → dispatch(kind, payload)
тик:   setInterval(1000 мс) → dispatch("tick")
```

### 2.2. Контракт виджета

Каждый виджет — фабрика, принимающая контекст и id, возвращающая объект:

```js
// возвращает: { el, update?(kind, payload), destroy?() }
// (поле column в basic.js — рудимент старой раскладки, ядром игнорируется)
export function weatherWidget(ctx) { /* … */ return { el, update }; }
```

- `el` — корневой элемент. Обязательная структура: `.widget` → внутри карточка `.glass` (у больших часов вместо стекла — `.digits`). Именно `.glass`/`.digits` участвуют в хит-тесте, клипе стекла и расчёте видимых граней.
- `update(kind, payload)` — живые события, таблица ниже.
- `destroy()` — вызывается при выключении виджета (снятие подписок, таймеров). Пример: `launcher.js` возвращает `offStates`, `viz.js` — отписку от спектра.

Ядро изолирует ошибки: падение одной фабрики или одного `update` логируется и не мешает остальным (`mountOne`/`dispatch` обёрнуты в try/catch).

### 2.3. Контекст `ctx`

Один и тот же для всех модулей. Живое состояние — через геттеры, чтобы фабрика никогда не держала устаревшую копию:

| Член | Что даёт |
|---|---|
| `ctx.s` | текущие настройки (геттер) |
| `ctx.weather`, `ctx.weatherError` | погода и последняя ошибка |
| `ctx.profile` | имя/хост/аватар Windows |
| `ctx.lastStats` | CPU/RAM/диск/батарея |
| `ctx.save(patch)` | сохранить патч настроек сверху вниз |
| `ctx.saveEntry(map, key, value)` | сохранить одну запись карты (`layout`, `sizes`, `scales`, `dateNotes`), чтобы не затирать чужие правки; `undefined` удаляет |
| `ctx.openPanel(anchor, opts)` | дневная панель (календарь, будильники, таймер) рядом с виджетом |

Системные возможности — через мост `window.cozy` (`src/preload.js`): диалоги выбора файлов, `fileUrl`/`imagesList`/`photosList`, `feed(kind, params)` с белым списком хостов в main, `feedImage` (кэш логотипов на диск), `popupMenu`, `openBrowser`/`openExternal`, `notify`, `mediaCommand`, `geocode` и т.д.

### 2.4. Живые события

`dispatch(kind, payload)` обходит все смонтированные виджеты и зовёт `w.update(kind, payload)`:

| kind | Когда | payload |
|---|---|---|
| `init` | сразу после монтирования | — |
| `settings` | настройки изменились (но список виджетов тот же) | — |
| `tick` | раз в секунду | — (не шлётся в игровом режиме) |
| `weather` | пришла погода или ошибка | — |
| `media` | «сейчас играет» | объект SMTC |
| `status` | сеть/звук и пр. | `{ rx, tx, net, … }` |
| `stats` | метрики системы | — (данные в `ctx.lastStats`) |

Виджеты с своими периодическими задачами (новости, акции, спорт) используют общий `poller(ms, fn)` из `feedwidgets.js` и дёргают его из `tick` — так частота автоматически замедляется в «слабом ПК» и замирает в игровом режиме.

### 2.5. Что виджет получает бесплатно

Всё это достаётся любому элементу `.widget > .glass` без единой строки кода в виджете:

| Возможность | Где | Как |
|---|---|---|
| Перетаскивание с магнитами, призрак места, Alt — свободно | `drag.js`, `layout.js` | `pointerdown` на `.widget` |
| Пропорциональный масштаб: уголок + Ctrl+колесо (0.6–1.8, шаг 1/20) | `drag.js` | грипы добавляются ядром в `mountOne` |
| Свободная ширина/высота для «растягиваемых» (`todo`, `notes`, `apps-*`) | `drag.js` (`STRETCHABLE`) | `--w`/`--h` + классы `sized-w/h` |
| Хит-тест: окно игнорирует мышь везде, кроме карточек (клики уходят на рабочий стол) | `hit.js` + `cozy.setHit` | селектор `.glass, .digits, .grip…` |
| Матовое стекло: размытую копию обоев видно только сквозь карточки | `clip.js` (clip-path, троттлинг 50 мс) | селектор `.glass` |
| Живое стекло поверх Wallpaper Engine | `clip.js` → `sendGlassRects` | то же |
| Тема, палитры, стили стекла frost/clear/tiles | `shared/theme.*`, CSS-переменные `--ink`, `--accent`, `--accent-2`… | наследуется |
| Раскладка: сохранённые места (доли экрана), дефолт из arrangement, расталкивание `freeSpot`, анимация «settle» | `widgets.js` + `layout.js` | позиция через `left/top` |
| Появление с каскадной анимацией | `--i` в `mountOne` | CSS |
| Контекстное меню: настройки, закрепить, размер, вернуть на место, убрать | `widgetmenu.js` | `contextmenu` на `.widget` |
| Ре-раскладка при изменении размеров карточки | `ResizeObserver` в `widgets.js` | автоматом |
| Фокус для полей ввода (окно обычно без фокуса) | `widgets.js` + `data-focus` | `cozy.focusWidgets()` |

### 2.6. Настройки и persistence

Цепочка хранения: `settings.json` в `%APPDATA%\Haze` → `src/main/settings.js` (`DEFAULTS`, `merge`, `normalize`) → всем окнам через `onSettings`. Два факта, на которых держится дизайн плагинов:

1. **`merge` сохраняет неизвестные ключи.** `merge(DEFAULTS, сохранённое)` проходит по сохранённому объекту и оставляет ключи, которых нет в `DEFAULTS`. Значит, записи вида `settings.widgets["my-plugin"]` и `settings.plugins["my-plugin"]` переживут любые будущие версии DEFAULTS.
2. **`normalize` принуждает к форме только известные ключи.** Новые карты плагинов достаточно добавить в `normalize` по образцу `launchers` (`mapOf(v, isPlain)`).

Окно настроек (`src/renderer/settings/`):

- список виджетов рисует `renderWidgetList()` из каталога `WIDGETS` (`shared/presets.js`: `id → [название, описание]`); грейка шестерёнки — из `WIDGET_SETTINGS` (функция, возвращающая HTML строк, либо `{ page }` — прыжок на отдельную страницу);
- строки настроек биндятся через `data-set="ключ"` / `data-set="a.b"` (один уровень вложенности) к `getPath`/`setPath`;
- переключатель виджета сохраняет `{ widgets: { …, [id]: true/false } }` — то же делает и «Убрать этот виджет» в контекстном меню.

### 2.7. Карта модулей

| Модуль | Что в нём |
|---|---|
| `widgets.js` | сборка: `ctx`, `FACTORIES`, монтирование, раскладка, `dispatch`, реакция на настройки |
| `basic.js` | профиль, мировое время, большие часы, плеер, погода, метрики |
| `extra.js` | календарь (мини), аналоговые часы, заметка, дела, помидоро |
| `tools.js` | сеть, цитата, фоторамка, поиск, конвертер картинок |
| `feedwidgets.js` | киберспорт, акции, спорт, телефон + общий `poller` |
| `news.js` | новости (RSS/Atom, Google News) |
| `viz.js` | «Звук»-карточка и «Медиа волна» (полоса), цвета обоев |
| `launcher.js` | панели приложений `apps-*` (сколько угодно, данные в `settings.launchers[id]`) |
| `calendar.js` | сетка месяца, интерактивный календарь, дневная панель (переиспользуется виджетом и панелью) |
| `drag.js` `hit.js` `clip.js` `layout.js` `panel.js` `ring.js` `widgetmenu.js` | взаимодействия и геометрия |
| `dom.js` `icons.js` `shapes.js` `sound.js` `audio.js` | помощники: `h`/`esc`/`sparkline`, SVG-иконки, формы фото, звуки, спектр звука |
| `widgets.css` | все стили (44 КБ), классы `w-*` на виджет |

### 2.8. Сколько мест надо тронуть, чтобы добавить виджет сегодня

Худший честный список (проверено по коду):

1. новый модуль-фабрика (или строка в существующем семействе);
2. `widgets.js`: импорт + строка в `FACTORIES`;
3. `shared/presets.js`: строка в `WIDGETS` (название/описание), при желании — в `PRESETS`;
4. `main/settings.js`: ключ в `DEFAULTS.widgets` + ключи конфигурации + при структурированных данных — форма в `normalize()`;
5. окно настроек: эмодзи в `WIDGET_ICONS` + строки в `WIDGET_SETTINGS`;
6. `widgets.css`: классы `w-<id>`.

Шесть правок в пяти файлах. Стороннему человеку это значит PR в ядро с конфликтом по всем шести точкам при каждом обновлении. Отсюда и предложение.

---

## 3. Цели и принципы плагинов

1. **Плагин = обычный виджет.** Никакого параллельного API: та же фабрика, тот же `ctx` (плюс срез `ctx.plugin`), те же события. Всё, что работает у встроенных, работает у плагинов.
2. **Стиль проекта.** Чистый JS без фреймворков и сборщиков; манифест — JSON; код плагина — ES-модуль, который рендерер импортирует напрямую с диска.
3. **Устойчивость.** Сломанный плагин не ломает ни окно, ни соседей: ошибки изолируются как у встроенных, плюс отдельный статус «сломан» на странице «Плагины».
4. **Безопасность по умолчанию.** Никакой сети из плагина (CSP уже запрещает), никаких путей в манифесте (только имена файлов в своей папке), никаких авто-установок.
5. **Обратная совместимость.** Встроенные виджеты никуда не деваются и регистрируются тем же реестром; миграция встроенных в плагины — опциональное будущее, не требование.

Не цели: маркет/магазин плагинов, изоляция в отдельных процессах, песочница JS, версионирование зависимостей между плагинами.

---

## 4. Спецификация плагина

### 4.1. Где живут плагины

Два корня (главный процесс сканирует оба):

```
%APPDATA%\Haze\plugins\    — пользовательские (поставил руками)
<resources>\plugins\       — «официальные» дополнения, поставляемые с exe
                             (необязательно; пустое — просто нет)
```

`resources/plugins` добавляется в `build.extraResources` рядом с `haze-sys.exe`. В dev-режиме вместо resources берётся `HAZE_PLUGINS=<путь>` (см. 5.5).

### 4.2. Структура папки

```
plugins/
└── weather-plus/
    ├── manifest.json    # описание, дефолты, декларация настроек
    ├── main.js          # ES-модуль: export default factory(ctx)
    ├── style.css        # необязательно: свои стили
    └── assets/          # необязательно: картинки (img-src file: уже разрешён)
```

Подпапки и дополнительные модули допустимы: `main.js` может импортировать `./lib/anything.js` — относительные импорты резолвятся от его `file:` URL, CSP это разрешает (`script-src 'self' file:`).

### 4.3. `manifest.json`

| Поле | Тип | Обязательно | Описание |
|---|---|---|---|
| `id` | string | да | `[a-z][a-z0-9-]{1,32}`; уникален; не должен совпадать с id встроенных виджетов |
| `name` | string | да | название в списке настроек |
| `description` | string | — | подпись в списке |
| `version` | string | да | версия плагина, `x.y.z` |
| `author` | string | — | кто сделал |
| `haze` | string | — | диапазон версий Haze: `">=0.2"`, `"<=1"`, `"0.2.0"` (точно). Несовместимый плагин показывается как сломан с причиной |
| `icon` | string | — | символ-иконка в списке (как сегодняшние `WIDGET_ICONS`; дефолт `▫`) |
| `entry` | string | — | имя .js-файла в папке (без путей), дефолт `main.js` |
| `style` | string | — | имя .css-файла в папке (без путей) |
| `defaults` | object | — | значения настроек по умолчанию → `settings.plugins.<id>` |
| `settings` | array | — | строки настроек (см. 4.4 и 5.4) |

Валидация — `src/main/plugins-schema.js` (чистый модуль, без Electron — его тестирует `npm test`):

```js
// Pure manifest checks — importable from `node --test` without Electron.
const ID_RE = /^[a-z][a-z0-9-]{1,32}$/;
const ENTRY_RE = /^[\w.-]{1,64}\.js$/;
const STYLE_RE = /^[\w.-]{1,64}\.css$/;

const parseVersion = (v) => String(v || "0").split(/[^\d]/).map(Number).slice(0, 3).map((n) => n || 0);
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
  try { m = JSON.parse(text); } catch (e) { return { error: `manifest.json не читается: ${e.message}` }; }
  if (!m || typeof m !== "object" || Array.isArray(m)) return { error: "manifest.json должен содержать объект" };
  if (!ID_RE.test(m.id || "")) return { error: "id: латиница в нижнем регистре, цифры и «-», 2–33 знака" };
  if (typeof m.name !== "string" || !m.name.trim()) return { error: "name: обязательное название" };
  if (m.version != null && !/^\d+(\.\d+){0,2}$/.test(String(m.version))) return { error: "version: ожидается x.y.z" };
  if (m.entry != null && !ENTRY_RE.test(m.entry)) return { error: "entry: только имя .js-файла внутри папки плагина" };
  if (m.style != null && !STYLE_RE.test(m.style)) return { error: "style: только имя .css-файла внутри папки" };
  if (m.defaults != null && typeof m.defaults !== "object") return { error: "defaults: объект со значениями по умолчанию" };
  if (m.settings != null && !Array.isArray(m.settings)) return { error: "settings: массив описаний строк" };
  if (m.haze != null && !/^(>=|<=)?\s*[\d.]+$/.test(String(m.haze))) return { error: 'haze: диапазон версий, например ">=0.2"' };
  return { value: { ...m, entry: m.entry || "main.js" } };
}

module.exports = { validateManifest, satisfies, ID_RE };
```

### 4.4. `main.js`: контракт фабрики и `ctx.plugin`

Один экспорт по умолчанию — та же фабрика, что у встроенных. Плагин не импортирует модули Haze (они недоступны ему с диска) — только свой код и `ctx`/`window.cozy`:

```js
export default function weatherPlus(ctx) {
  // ctx.plugin — срез, доступный только плагинам:
  //   ctx.plugin.id        "weather-plus"
  //   ctx.plugin.version    "1.0.0"
  //   ctx.plugin.api        1 (версия контракта плагинов)
  //   ctx.plugin.cfg        живой геттер настроек плагина (никогда не устаревает)
  //   ctx.plugin.setCfg({ days: 5 })  — запись одного патча, не задевающая чужие ключи
  const el = document.createElement("div");
  el.className = "widget w-weather-plus";
  el.innerHTML = `<div class="glass"><div class="temp"></div></div>`;
  function paint() { el.querySelector(".temp").textContent = `${ctx.plugin.cfg.days} дн.`; }
  return { el, update(kind) { if (kind === "init" || kind === "settings") paint(); } };
}
```

Правила жизненного цикла — как у встроенных: `el` обязан содержать `.glass` (или `.digits`); `update("init")` вызывается после монтирования; `destroy()` — при выключении; исключения изолируются.

`settings` в манифесте — декларация строк для шестерёнки в настройках. Три типа на старте:

```json
"settings": [
  { "type": "text",   "key": "days",   "label": "Дней прогноза", "hint": "1–7" },
  { "type": "toggle", "key": "metric", "label": "Метрические единицы" },
  { "type": "seg",    "key": "wind",   "label": "Ветер", "options": [["ms", "м/с"], ["kmh", "км/ч"]] }
]
```

Значения хранятся в `settings.plugins.<id>.<key>`. Строки рендерит окно настроек (5.4) — плагиновый код не участвует.

### 4.5. `style.css`

- Плагин наследует весь каркас: `.widget`, `.glass`, тема, `--w`/`--h`, грипы, анимации.
- Свои классы обязательно префиксуются: `.w-<id> .<что-то>` — коллизий с ядром и соседями нет по договорённости (как классы `w-*` сегодня).
- Файл подключается одним `<link>` (CSP `style-src … file:` уже это позволяет).

### 4.6. Чего плагин не может

- **Ходить в сеть.** `connect-src 'none'`; всё сетевое — только существующие методы `window.cozy` (`feed`, `geocode`, `favicon`…) с их белыми списками. Свои хосты — фаза 3 (5.6), по умолчанию выключено.
- **Подтягивать скрипты снаружи.** `script-src 'self' file:` — только свой диск.
- **Вылезать за пределы своей карточки** в хит-тесте и клипе (это следствие `.glass`, и оно же — защита).
- **Менять чужие настройки.** `ctx.plugin.setCfg` пишет только в свой срез; `ctx.save` остаётся доступным (как у встроенных), но правила вежливости для авторов описаны в `docs/PLUGINS.md`.

Рекомендации (не принуждение): экранировать всё пользовательское в `innerHTML` через `esc()`-аналог (`eslint-plugin-no-unsanitized` в репозитории уже учит этому стилю); не держать таймеров без `destroy()`; не поллить чаще `tick`.

---

## 5. Реализация в Haze

### 5.1. Фаза 0 — реестр (чистый рефакторинг)

Ничего не меняет для пользователя; `npm test`/`lint` зелёные; экран неотличим.

**Новый `src/renderer/widgets/registry.js`:**

```js
// One place that knows every widget id: built-ins register at boot,
// plugins join when their module imports. widgets.js asks the registry,
// never a hand-written literal.
export function createRegistry() {
  const factories = new Map(); // id → { factory, source, manifest?, error? }

  return {
    register(id, factory, { source = "builtin", manifest } = {}) {
      factories.set(id, { factory, source, manifest, error: null });
    },
    registerBroken(id, manifest, error) {
      factories.set(id, { factory: null, source: "plugin", manifest, error });
    },
    get: (id) => factories.get(id) || null,
    ids: () => [...factories.keys()],
  };
}
```

**Новый `src/renderer/widgets/builtins.js`** — сегодняшний литерал `FACTORIES` один в один, оформленный регистрацией:

```js
import { profileWidget, worldWidget, bigClockWidget, playerWidget, weatherWidget, statsWidget } from "./basic.js";
// … остальные импорты как в widgets.js сегодня …

export function registerBuiltins(registry) {
  registry.register("profile", profileWidget);
  registry.register("worldClock", worldWidget);
  // … …
  registry.register("sound", soundWidget);
}
```

**В `widgets.js`:** `FACTORIES` удаляется; `widgetIds()`/`mountOne()` спрашивают реестр:

```js
const registry = createRegistry();
registerBuiltins(registry);

function widgetIds() {
  const order = arrangement().flatMap((g) => g.cols.flat());
  const ids = [...new Set([...order, ...registry.ids()])].filter((id) => registry.get(id)?.factory && settings.widgets[id]);
  return [...ids, ...Object.keys(settings.launchers)];
}
// mountOne: w = id.startsWith("apps-") ? launcherWidget(ctx, id) : registry.get(id).factory(ctx, id);
```

### 5.2. Фаза 1 — сканер в главном процессе

**Новый `src/main/plugins.js`:**

```js
// Discovers widget plugins: folders with a manifest.json. Two roots:
//   userData/plugins  — what the user dropped in;
//   resources/plugins — extras shipped with the app (dev: $HAZE_PLUGINS).
// Only manifests are read here; the renderer imports the code itself.
const fs = require("node:fs");
const path = require("node:path");
const { app } = require("electron");
const { pathToFileURL } = require("node:url");
const { validateManifest, satisfies } = require("./plugins-schema.js");

function roots() {
  const out = [path.join(app.getPath("userData"), "plugins")];
  out.push(process.env.HAZE_PLUGINS || path.join(process.resourcesPath, "plugins"));
  return out;
}

function readOne(root, name) {
  const dir = path.join(root, name);
  let raw;
  try { raw = fs.readFileSync(path.join(dir, "manifest.json"), "utf8"); }
  catch { return { id: name, dir, error: "manifest.json не найден" }; }
  const m = validateManifest(raw);
  if (m.error) return { id: name, dir, error: m.error };
  const p = { ...m.value, dir };
  if (p.haze && !satisfies(app.getVersion(), p.haze)) {
    return { id: p.id, dir, error: `требует Haze ${p.haze} (сейчас ${app.getVersion()})`, manifest: p };
  }
  p.entryUrl = pathToFileURL(path.join(dir, p.entry)).href;
  p.styleUrl = p.style ? pathToFileURL(path.join(dir, p.style)).href : null;
  return p;
}

function list() {
  const out = [];
  const seen = new Set();
  for (const root of roots()) {
    let dirs = [];
    try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); }
    catch { continue; } // no folder yet — fine
    for (const d of dirs.sort((a, b) => a.name.localeCompare(b.name))) {
      const p = readOne(root, d.name);
      if (seen.has(p.id)) p.error = "id уже занят другим плагином";
      seen.add(p.id);
      out.push(p);
    }
  }
  return out;
}

// Hot reload (phase 2): 300 ms debounce over both roots, then a broadcast.
function watch(onChange) { /* fs.watch(roots, { recursive: true }, debounce(onChange)) */ }

module.exports = { list, watch };
```

**Правки `src/main/main.js`** (точечно):

```js
// 1) до первого обращения к настройкам:
const plugins = require("./plugins");
settings.attachPlugins(plugins.list());          // DEFAULTS узнают о плагинах до load()

// 2) существующий белый список карт для settings:entry (+ plugins):
const ENTRY_MAPS = new Set(["layout", "sizes", "scales", "dateNotes", "plugins"]);

// 3) IPC:
ipcMain.handle("plugins:list", () => plugins.list());
ipcMain.handle("plugins:open", () => { shell.openPath(pluginsDir); }); // кнопка на странице «Плагины»

// 4) оповещение окон (в main.js уже есть перечень окон):
plugins.watch(() => sendPlugins());
const sendPlugins = () => for (const w of liveWindows()) w.webContents.send("plugins", plugins.list());
```

**Правки `src/main/settings.js`:**

```js
// в DEFAULTS добавляется пустая карта:
plugins: {},

let pluginIds = [];
/** Called once at boot, before any settings load. */
function attachPlugins(list) {
  pluginIds = list.filter((p) => !p.error).map((p) => p.id);
  for (const p of list) {
    if (p.error) continue;
    DEFAULTS.widgets[p.id] = false;                          // плагины по умолчанию выключены
    DEFAULTS.plugins[p.id] = structuredClone(p.defaults || {}); // и их конфиг известен
  }
}

// в normalize() — по образцу launchers:
s.plugins = mapOf(s.plugins, isPlain);
```

Как работает совместимость (см. 2.6): `merge` тащит сохранённые `widgets.<pluginId>`/`plugins.<pluginId>` поверх расширенных DEFAULTS; `mapOf` выкидывает только не-объекты. Настройки выключенного/удалённого плагина остаются в `settings.json` и переживают переустановку.

**`src/preload.js`:**

```js
// Plugins
plugins: () => ipcRenderer.invoke("plugins:list"),
onPlugins: on("plugins"),
```

### 5.3. Фаза 1 — загрузчик в окне виджетов

**Новый `src/renderer/widgets/plugins.js`:**

```js
// Imports plugin modules and registers their factories. A broken plugin
// never breaks the window: it's registered as broken and skipped at mount.
export async function loadPlugins(registry, installed) {
  const styles = [];
  for (const p of installed) {
    if (p.error) {
      registry.registerBroken(p.id, p, new Error(p.error));
      console.error(`[plugin ${p.id}] ${p.error}`);
      continue;
    }
    try {
      const mod = await import(p.entryUrl);
      if (typeof mod.default !== "function") throw new Error("main.js должен экспортировать фабрику (export default)");
      registry.register(p.id, (ctx) => mod.default(pluginCtx(ctx, p)), { source: "plugin", manifest: p });
      if (p.styleUrl) styles.push(p.styleUrl);
    } catch (e) {
      registry.registerBroken(p.id, p, e);
      console.error(`[plugin ${p.id}] не загрузился:`, e);
    }
  }
  // One <link> per plugin stylesheet (CSP style-src allows file:).
  for (const href of styles) document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href }));
}

// The plugin sees the shared ctx plus a plugin-scoped slice: its own config
// (live, never a stale copy) and a save that can't clobber anyone else.
function pluginCtx(ctx, p) {
  const id = p.id;
  const cfgOf = (s) => s.plugins?.[id] || {};
  return {
    ...ctx,
    plugin: {
      id,
      version: p.version || "",
      api: 1,
      get cfg() { return cfgOf(ctx.s); },
      setCfg(patch) { return ctx.saveEntry("plugins", id, { ...cfgOf(ctx.s), ...patch }); },
    },
  };
}
```

**В `widgets.js`** — две точки:

```js
// до mountAll(): плагины должны быть в реестре раньше первой раскладки
await loadPlugins(registry, await window.cozy.plugins());
// … затем как сегодня: mountAll(); placeAll(); cozy.widgetsReady();

// и реакция на изменения списка (фаза 2 доделает diff):
window.cozy.onPlugins(async (list) => { /* re-import changed, then syncWidgets() */ });
```

Важно: `syncWidgets()`/`applySettings()` не меняются — переключатель плагина в настройках меняет `settings.widgets["<id>"]`, существующая проверка `widgetsChanged` сама вызывает `syncWidgets()`, и плагин появляется/исчезает как любой встроенный.

### 5.4. Фаза 1 — настройки: хранение и окно

Хранение: вкл/выкл — `settings.widgets.<pluginId>` (тот же механизм, что у встроенных); конфиг — `settings.plugins.<pluginId>.<key>`.

**`src/renderer/settings/settings.js`:**

```js
// Живой список плагинов:
let plugins = await window.cozy.plugins();
window.cozy.onPlugins((l) => { plugins = l; renderWidgetList(); renderPluginsPage(); });

// Каталог для списка виджетов = встроенные + плагины:
function allWidgets() {
  const out = { ...WIDGETS };                                  // встроенные: id → [имя, описание]
  for (const p of plugins) if (!p.error) out[p.id] = [p.name, p.description || ""];
  return out;
}
// Иконка: WIDGET_ICONS[id] || manifest.icon || "▫".

// Шестерёнка плагина — строки из манифеста, тот же markup, что у встроенных:
function pluginRows(p) {
  return (p.settings || []).map((row) => {
    const key = `plugins.${p.id}.${row.key}`;
    if (row.type === "seg") return `<div class="row"><span>${esc(row.label)}</span>${seg(key, Object.fromEntries(row.options))}</div>`;
    if (row.type === "text") return `<label class="row"><span>${esc(row.label)}<small>${esc(row.hint || "")}</small></span><input type="text" data-text="${key}" value="${esc(String(getPath(key) ?? ""))}" /></label>`;
    if (row.type === "toggle") return `<label class="row"><span>${esc(row.label)}</span><input type="checkbox" class="switch" data-toggle="${key}" ${getPath(key) ? "checked" : ""} /></label>`;
    return "";
  }).join("");
}
// renderWidgetList: для плагиновых id — WIDGET_SETTINGS[id] = () => pluginRows(manifest).
```

Многоточечные пути (сегодня `getPath`/`setPath` понимают один уровень `a.b`; плагинам нужно `plugins.<id>.<key>`):

```js
function getPath(key) {
  return key.split(".").reduce((o, k) => o?.[k], s);
}

/** Save at any depth, rebuilding every level from the live settings so
 *  nothing else in those objects is lost (siblings survive). */
function setPath(key, v) {
  const walk = (obj, parts) =>
    parts.length === 1
      ? { [parts[0]]: v }
      : { [parts[0]]: { ...(obj?.[parts[0]] ?? {}), ...walk(obj?.[parts[0]], parts.slice(1)) } };
  return save(walk(s, key.split(".")));
}

// существующий обработчик data-text теперь тоже через setPath:
$("#widgetToggles").addEventListener("change", (e) => {
  const f = e.target.closest("[data-text]");
  if (f) setPath(f.dataset.text, f.value.trim());
  const t = e.target.closest("[data-toggle]");
  if (t) setPath(t.dataset.toggle, t.checked);
});
```

**`src/renderer/settings/index.html`:** кнопка в навигации и новая секция:

```html
<button type="button" data-page="plugins"><i aria-hidden="true" data-icon="grid"></i>Плагины</button>
…
<section data-page="plugins">
  <header><h1>Плагины</h1><p>Виджеты-добавки из папки %APPDATA%\Haze\plugins.</p></header>
  <div class="card" id="pluginList"></div>
  <div class="row"><span>Папка плагинов<small>Киньте туда папку с manifest.json — Haze подхватит сам</small></span>
    <div class="actions"><button class="btn ghost" id="openPlugins">Открыть</button><button class="btn ghost" id="rescanPlugins">Обновить</button></div>
  </div>
</section>
```

`renderPluginsPage()` рисует по строке на плагин: иконка, имя, версия/автор, статус — «работает» / «выключен» / «сломан: причина». Поиск по настройкам индексирует секции автоматически — плагины ищутся бесплатно. В `NOT_SHOWN` добавляется `"plugins"` (правки конфига с рабочего стола не дёргают страницу).

### 5.5. Фаза 2 — удобство разработчика

- **Горячая перезагрузка.** `fs.watch` обоих корней (дебаунс 300 мс) → `onPlugins`. Окно виджетов сравнивает списки: исчезшие — `unmountOne`, изменившиеся — повторный `import(entryUrl + "?t=" + Date.now())` (query сбрасывает кэш модулей) и перемонтирование, новые — монтирование. Итог — один `placeAll()`.
- **Dev-режим.** `HAZE_PLUGINS=examples/plugins` (уже в `roots()`): примеры из репозитория грузятся без копирования в `%APPDATA%`.
- **Страница «Плагины»** показывает причину каждой ошибки и кнопку «Обновить» (`plugins:list` + широковещательный refresh).
- **`docs/PLUGINS.md`** — руководство автора: структура, контракт, что бесплатно, что нельзя, чек-лист перед публикацией (esc, destroy, версии).
- **Раздел в `CONTRIBUTING.md`** — «как прислать плагин» (папка в `examples/plugins`, PR без правок ядра).

### 5.6. Фаза 3 — сеть для плагинов (опционально, отдельно обсуждаем)

Единственный безопасный образец в проекте — главный процесс: белые списки хостов, кэш на диск (`feedImage`), разбор не в рендерере (HLTV грузится в скрытом окне). Предложение по образцу:

- `manifest.json`: `"hosts": ["api.example.com"]` — без списка плагин не имеет сети;
- мост: `cozy.pluginFetch(pluginId, url)` — main проверяет хост по списку того плагина, лимит частоты (например, 1 запрос/мин на плагин), кэш ответов на диск с TTL, потолок размера;
- страница «Плагины» честно показывает: «ходит на api.example.com».

Что сознательно НЕ предлагаем: прокси произвольных URL, куки/авторизации, скачивание кода.

---

## 6. Пример плагина целиком

`examples/plugins/hello-clock/` — рабочие часы-карточка с настройками. Три файла, ноль строк в ядре Haze.

**`manifest.json`:**

```json
{
  "id": "hello-clock",
  "name": "Часы (пример)",
  "description": "Плагин-пример: стеклянная карточка со временем и подписью",
  "version": "1.0.0",
  "author": "Haze",
  "haze": ">=0.2",
  "icon": "🕓",
  "entry": "main.js",
  "style": "style.css",
  "defaults": { "label": "Привет, плагины", "seconds": true },
  "settings": [
    { "type": "text", "key": "label", "label": "Подпись", "hint": "Любой текст" },
    { "type": "toggle", "key": "seconds", "label": "Показывать секунды" }
  ]
}
```

**`main.js`** (самодостаточный, без импортов из Haze):

```js
const pad = (n) => String(n).padStart(2, "0");

export default function helloClock(ctx) {
  const root = document.createElement("div");
  root.className = "widget w-hello-clock";
  root.innerHTML = `
    <div class="glass">
      <div class="hc-time num"></div>
      <div class="hc-label muted"></div>
    </div>`;

  const time = root.querySelector(".hc-time");
  const label = root.querySelector(".hc-label");

  function paint() {
    const d = new Date();
    time.textContent = ctx.plugin.cfg.seconds
      ? `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
      : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    label.textContent = ctx.plugin.cfg.label || "";
  }

  return {
    el: root,
    update(kind) {
      if (kind === "init" || kind === "settings" || kind === "tick") paint();
    },
  };
}
```

**`style.css`:**

```css
/* Scoped by the plugin's own class: never style bare .widget or .glass. */
.w-hello-clock .hc-time { font-size: 46px; font-weight: 700; letter-spacing: 2px; }
.w-hello-clock .hc-label { font-size: 13px; margin-top: 6px; }
```

Что получит автор без усилий: стекло и размытие обоев под карточкой, перетаскивание с магнитами, масштаб, контекстное меню, тему, переключатель и шестерёнку в настройках, поиск по настройкам, сохранение позиции и размеров, анимации, изоляцию ошибок.

Второй пример (в фазе 2) — «Своя лента»: показывает переиспользование моста без новой сети:

```js
// фрагмент main.js плагина my-feed: готовый канал news/search из главного процесса
async function load() {
  const d = await window.cozy.feed("news", { kind: "search", value: ctx.plugin.cfg.query || "space" });
  items = parseRss(d.xml).slice(0, 5);   // разбор — как в news.js, сокращён
  paint();
}
// и дёргаем load() из update("tick") через собственный poller по образцу feedwidgets.js
```

---

## 7. План по фазам

### Фаза 0 — реестр (нулевая по риску)
- [ ] `widgets/registry.js`, `widgets/builtins.js`; `widgets.js` на реестре; `FACTORIES` удалён
- [ ] `npm run lint`, `npm test` зелёные; визуально ничего не изменилось

### Фаза 1 — загрузчик (MVP, всё из раздела 5)
- [ ] `main/plugins-schema.js` (чистая валидация + semver) и `main/plugins.js` (скан, watch-заглушка)
- [ ] `main.js`: `attachPlugins` до загрузки настроек; `ENTRY_MAPS` + `"plugins"`; IPC `plugins:list`/`plugins:open`; рассылка `onPlugins`
- [ ] `main/settings.js`: `DEFAULTS.plugins = {}`, `attachPlugins`, `normalize: mapOf(plugins)`
- [ ] `preload.js`: `plugins()`, `onPlugins()`
- [ ] рендерер: `widgets/plugins.js` (loadPlugins + pluginCtx + стили), `widgets.js` — await до `mountAll()`
- [ ] окно настроек: `allWidgets()`, `pluginRows()`, многоточечные `getPath/setPath`, `data-toggle`, секция «Плагины», `NOT_SHOWN` + plugins
- [ ] `examples/plugins/hello-clock`, `docs/PLUGINS.md`, строка в `CHANGELOG.md`
- [ ] `test/plugins.test.js`

Приёмка фазы 1:
1. папка плагина в `%APPDATA%\Haze\plugins` → виджет в списке настроек с иконкой, включается, появляется с анимацией;
2. перетаскивается, масштабируется, блюрится, меняет тему; позиция и размер сохраняются между перезапусками;
3. `settings.json` содержит `widgets["hello-clock"]` и `plugins["hello-clock"]`; переживает перезапуск и «переустановку» плагина;
4. сломанный манифест/код → статус «сломан» с причиной, остальные виджеты живут;
5. выключение плагина — «Убрать этот виджет» и переключатель работают одинаково;
6. без папки `plugins` Haze ведёт себя байт-в-байт как раньше.

### Фаза 2 — удобство разработчика
- [ ] горячая перезагрузка (watch + diff + cache-bust, перемонтируется только затронутый)
- [ ] `HAZE_PLUGINS` для дев-режима; `examples/plugins/my-feed`
- [ ] страница «Плагины»: причины ошибок, «Обновить», «Открыть папку»
- [ ] `CONTRIBUTING.md`: раздел про плагины; `docs/PLUGINS.md` финализируется

### Фаза 3 — сеть (опционально, только после обсуждения в issue)
- [ ] `manifest.hosts`, `cozy.pluginFetch` (белый список, кэш, лимит частоты), видимость на странице «Плагины»
- [ ] чек-лист безопасности в руководстве автора

---

## 8. Тесты

`test/plugins.test.js` (node --test, без Electron — проверяет чистые модули):

```js
import test from "node:test";
import assert from "node:assert/strict";
import { validateManifest, satisfies } from "../src/main/plugins-schema.js";

test("manifest: минимальный корректный получает дефолтный entry", () => {
  const r = validateManifest(JSON.stringify({ id: "hello", name: "Привет", version: "1.0.0" }));
  assert.equal(r.error, undefined);
  assert.equal(r.value.entry, "main.js");
});

test("manifest: плохие id и пути в entry отклоняются", () => {
  for (const id of ["", "UPPER", "с-кириллицей", "a b", "x".repeat(40)])
    assert.ok(validateManifest(JSON.stringify({ id, name: "n" })).error, id);
  assert.ok(validateManifest('{"id":"a","name":"n","entry":"../etc/main.js"}').error);
  assert.ok(validateManifest('{"id":"a","name":"n","entry":"https://evil/x.js"}').error);
});

test("range: >= и точные версии", () => {
  assert.ok(satisfies("0.2.4", ">=0.2"));
  assert.ok(!satisfies("0.1.9", ">=0.2"));
  assert.ok(satisfies("1.0.0", "1.0.0"));
  assert.ok(!satisfies("1.0.1", "1.0.0"));
});
```

Плюс (в существующем стиле тестов настроек): `attachPlugins` + `normalize` — плагиновые дефолты попадают в `DEFAULTS`, чужие ключи в `plugins` переживают `normalize`, `undefined` из `saveEntry` удаляет запись.

---

## 9. Риски и открытые вопросы

1. **Динамический `import()` файла с диска.** Electron сегодня разрешает импорт `file:`-модулей из `file:`-страницы (репозиторий уже целиком на статических `file:`-модулях, CSP это допускает). Если будущая версия ужесточит — замена на собственный протокол: `protocol.handle("haze-plugin", …)` в main и `script-src 'self' haze-plugin:` в CSP. Это ~15 строк, закладываться сразу не предлагаю.
2. **Коллизии CSS-классов между плагинами.** Решается конвенцией `.w-<id>` (как сегодня между встроенными); изоляции по Shadow DOM не предлагаем — она ломает наследование темы и `.glass`-механику ядра.
3. **Принуждение типов в `plugins.<id>`.** На старте — как у `launchers` (`mapOf` + `isPlain`), без погони за типами значений. Если понадобится — по образцу `normalize` для будильников.
4. **`column` в фабриках** — рудимент, ядром игнорируется; удалить отдельным мелким PR, не в фазе 0.
5. **Удалённый плагин в пользовательских пресетах.** `userPresets` хранит снимок `widgets`; id несуществующего плагина просто не монтируется (`widgetIds` фильтрует по реестру), при возврате плагина пресет снова полный. Ничего делать не надо — фиксируем как поведение.
6. **Общие «не-виджеты»** (полоса «Медиа волна», спектр `audio.js`) — плагинам недоступны. Если появятся желающие делать визуализаторы — вынесем `ctx.spectrum(fn)` в отдельной фазе.
7. **Обновление плагина со сменой схемы настроек** — merge сохранит старые ключи рядом с новыми; миграций не обещаем, в руководстве просим авторов не переименовывать `key`.

---

## 10. Сводка изменений по файлам

| Файл | Статус | Фаза |
|---|---|---|
| `src/renderer/widgets/registry.js` | новый | 0 |
| `src/renderer/widgets/builtins.js` | новый (перенос `FACTORIES`) | 0 |
| `src/renderer/widgets/widgets.js` | правка: реестр, `await loadPlugins` до `mountAll`, `onPlugins` | 0/1/2 |
| `src/main/plugins-schema.js` | новый | 1 |
| `src/main/plugins.js` | новый | 1 (watch — 2) |
| `src/main/main.js` | правка: init, IPC, `ENTRY_MAPS` + plugins, рассылка | 1 |
| `src/main/settings.js` | правка: `DEFAULTS.plugins`, `attachPlugins`, `normalize` | 1 |
| `src/preload.js` | правка: `plugins()`, `onPlugins()` | 1 |
| `src/renderer/widgets/plugins.js` | новый: loadPlugins + pluginCtx + стили | 1 |
| `src/renderer/settings/settings.js` | правка: allWidgets, pluginRows, многоточечные пути, страница | 1 |
| `src/renderer/settings/index.html` | правка: навигация и секция «Плагины» | 1 |
| `examples/plugins/hello-clock/` | новый пример | 1 |
| `examples/plugins/my-feed/` | новый пример | 2 |
| `docs/PLUGINS.md` | новый документ | 1 |
| `test/plugins.test.js` | новый | 1 |
| `CONTRIBUTING.md`, `CHANGELOG.md` | правки | 1/2 |

---

*Приложено к issue «Виджеты как подключаемые модули (плагины)». Обсуждение и правки плана — в комментариях; реализация начинается с фазы 0, она обратима и ничего не меняет для пользователя.*
