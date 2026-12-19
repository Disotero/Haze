# Плагины Haze: открытая платформа виджетов

Плагин — это обычный виджет Haze, лежащий папкой на диске: Haze сам его находит, показывает в настройках и монтирует на рабочий стол с теми же возможностями, что у встроенных (перетаскивание, магниты, масштаб, матовое стекло, тема, контекстное меню, сохранение позиции).

**Честное предупреждение.** Плагины — сторонний исполняемый код. Haze не проверяет их содержимое и не ограничивает их работу: плагин может ходить в интернет куда угодно, запрашивать любые API, использовать токены и авторизации. Устанавливайте только плагины от авторов, которым доверяете, — вы сами отвечаете за выбор источников.

## 1. Установка

```
%APPDATA%\Haze\plugins\    — просто скопируйте папку плагина сюда
```

Кнопки «Открыть» и «Обновить» — на странице «Плагины» в настройках. Изменения файлов плагина подхватываются сами: Haze перечитывает папку и перезапускает окно виджетов. Для разработки: переменная окружения `HAZE_PLUGINS=<путь>` (например, `HAZE_PLUGINS=examples/plugins npm start`).

Краткое руководство для авторов — `examples/plugins/README.md`: структура, манифест, контракт фабрики, доступы и чек-лист. Оно же само появляется в папке плагинов пользователя при первом запуске (правки не перезаписываются), а пример `net-test` поставляется с Haze — в списке «Плагины», выключен по умолчанию.

## 2. Структура папки и manifest.json

```
weather-plus/
├── manifest.json    # описание, дефолты, декларация настроек — источник правды
├── main.js          # ES-модуль: export default factory(ctx)
├── style.css        # необязательно
├── lib/             # необязательно: свои модули для относительных импортов
└── assets/          # необязательно: картинки и прочие ресурсы
```

| Поле | Тип | | Описание |
|---|---|---|---|
| `id` | string | обязателен | `[a-z][a-z0-9-]{1,32}`; уникален; не должен совпадать с id встроенных виджетов |
| `name` | string | обязателен | название в списке настроек |
| `version` | string | обязателен | `x.y.z` |
| `description` | string | — | подпись в списке |
| `author` | string | — | кто сделал |
| `haze` | string | — | диапазон версий Haze: `">=0.2"`, `"<=1"`, `"0.2.0"` (точно) |
| `icon` | string | — | символ в списках (дефолт `▫`) |
| `entry` | string | — | имя .js-файла (без путей), дефолт `main.js` |
| `style` | string | — | имя .css-файла (без путей) |
| `defaults` | object | — | дефолты настроек → `settings.plugins.<id>` |
| `settings` | array | — | декларация строк настроек: `text` / `toggle` / `seg` |

## 3. Контракт фабрики

```js
// main.js
export default function weatherPlus(ctx) {
  // ctx.plugin.id, ctx.plugin.version, ctx.plugin.api — паспорт плагина
  // сборка DOM
  return { el, update?(kind, payload), destroy?() };
}
```

- `el` — корень `.widget`, внутри обязательна карточка `.glass`: она участвует в хит-тесте, клипе стекла и масштабировании.
- `update(kind, payload)` — события: `init` (после монтирования), `settings`, `tick` (раз в секунду, замирает в игровом режиме), `weather`, `media`, `status`, `stats`.
- `destroy()` — вызывается при выключении/удалении/перезагрузке плагина: снимайте таймеры, подписки и обработчики. Падение одного плагина изолируется — остальные виджеты продолжают работать.

## 4. Интерфейс виджета

Всё, что умеет встроенный виджет, доступно и плагину: dragging с магнитами, масштаб (уголок + Ctrl+колесо), матовое стекло с размытием обоев, тема и палитры, контекстное меню, страница в настройках с шестерёнкой. Классы — только с префиксом `.w-<id>`:

```css
.w-hello-clock .hc-time { font-size: 46px; }
```

## 5. Настройки: `ctx.plugin.cfg` и `ctx.plugin.setCfg`

```js
const label = ctx.plugin.cfg.label;          // живой срез настроек
ctx.plugin.setCfg({ label: "Привет" });      // патч своего среза
```

Значения хранятся в `settings.plugins.<id>`, дефолты — из `defaults` манифеста. Строки настроек объявляются декларативно (`settings` в манифесте, типы `text`/`toggle`/`seg`) — окно настроек рисует их само, код плагина не участвует.

## 6. `ctx.plugin.request`: универсальные HTTP-запросы

Любой метод, любые заголовки, любой адрес. Запрос выполняет основной процесс Haze, поэтому **CORS не применяется**. HTTP-ошибки (401, 404, 500) — это обычные ответы: `ok=false`, но тело и статус читаются. Ответ — настоящий `Response`, как у fetch:

```js
const response = await ctx.plugin.request("https://api.example.com/data", {
  method: "POST",
  headers: {
    "Authorization": "Bearer YOUR_TOKEN",
    "Content-Type": "application/json",
    "X-Custom-Header": "example",
  },
  body: JSON.stringify({ action: "get-data" }),
});

if (!response.ok) {
  console.error(response.status);
  console.error(await response.text());
  return;
}

const data = await response.json();
```

Поддерживается: GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS, свои заголовки, Bearer-токены, JSON и текст в теле, бинарные тела (`Uint8Array`), редиректы (следуются автоматически), опциональный `timeout` в миллисекундах. `response.url` — итоговый адрес после редиректов. Транспортные ошибки (DNS, таймаут, слишком большой ответ) бросают исключение — оборачивайте в try/catch.

Предохранители моста (чтобы один виджет не подвешивал всю программу): если `timeout` не передан, запрос всё равно завершится через 60 секунд; ответ длиннее 20 МБ прерывается ошибкой; одновременно выполняется не больше 8 запросов. Для long-polling передавайте `timeout` явно (до 10 минут).

## 7. Прямой fetch, XMLHttpRequest и WebSocket

CSP окна виджетов разрешает прямые соединения к http/https/ws/wss:

```js
// прямой fetch — подчиняется CORS сервера
const res = await fetch("https://api.example.com/data");
const data = await res.json();

// поток обновлений в реальном времени
const ws = new WebSocket("wss://stream.example.com/feed");
ws.onmessage = (e) => paint(JSON.parse(e.data));

// серверные события
const es = new EventSource("https://api.example.com/stream");
```

## 8. CORS: разница между fetch и `ctx.plugin.request`

| | прямой `fetch` | `ctx.plugin.request` |
|---|---|---|
| Кто выполняет | браузер (окно виджетов) | основной процесс Haze |
| CORS | применяется — сервер должен разрешить домен Haze | не применяется |
| Куда годится | API с `Access-Control-Allow-Origin: *` | любые API, включая без CORS |
| WebSocket | ✓ (`wss://`) | — (только http/https) |
| Что выбрать | первым делом — он проще | если сервер не отдаёт CORS-заголовки |

## 9. POST и JSON — см. пример в §6. Заголовок `Content-Type: application/json` и `JSON.stringify` — всё стандартное. ## 10. Authorization и API-токены

Любые заголовки уходят как есть. Токен можно хранить в настройках плагина (`defaults` + `settings` типа `text`) — он попадёт в `settings.json` рядом с остальными данными Haze на этом компьютере:

```js
const response = await ctx.plugin.request("https://api.github.com/user", {
  headers: { Authorization: `Bearer ${ctx.plugin.cfg.token}`, Accept: "application/vnd.github+json" },
});
```

Загрузите бинарные данные (`Uint8Array` — картинка, файл) и отдайте их в DOM:

```js
const response = await ctx.plugin.request("https://example.com/photo.jpg");
const blob = new Blob([await response.arrayBuffer()], { type: response.headers.get("content-type") || "image/jpeg" });
img.src = URL.createObjectURL(blob);
```

## 12. Обработка HTTP-ошибок

```js
const response = await ctx.plugin.request(url);
if (!response.ok) {
  // 401 — протух токен, 404 — нет данных, 500 — сервер лежит:
  // это ответы сервера, читайте их, а не только статус
  const details = await response.text();
  show(response.status, details.slice(0, 200));
  return;
}
```

## 13. Кеширование на стороне плагина

Haze не кеширует сетевые запросы — каждый `request()` идёт в сеть. Если вашему виджету нужен кеш (данные меняются редко, а опрос частый) — держите его в памяти плагина:

```js
let cache = { at: 0, data: null };
async function loadData() {
  if (Date.now() - cache.at < 60000) return cache.data;   // свежее минуты — из памяти
  const response = await ctx.plugin.request("https://api.example.com/data");
  cache = { at: Date.now(), data: await response.json() };
  return cache.data;
}
```

## 14. Жизненный цикл: `update()` и `destroy()`

```js
export default function cryptoTicker(ctx) {
  const el = document.createElement("div");
  el.className = "widget w-crypto-ticker";
  el.innerHTML = '<div class="glass"><div class="price"></div></div>';
  const price = el.querySelector(".price");
  let timer = null;

  async function refresh() {
    try {
      const r = await ctx.plugin.request("https://api.example.com/rate");
      price.textContent = (await r.json()).rate;
    } catch (e) {
      price.textContent = "нет сети";
    }
  }

  return {
    el,
    update(kind) {
      if (kind === "init") { refresh(); timer = setInterval(refresh, 30000); }
    },
    destroy() {
      clearInterval(timer);        // обязательно: таймеры и подписки — за вами
      URL.revokeObjectURL?.(el.dataset.blobUrl);
    },
  };
}
```

## 15. Горячая перезагрузка

Правка любого файла плагина (код, стили, манифест, вложенные модули) подхватывается сама: Haze замечает изменение, перечитывает папку и перезапускает окно виджетов целиком — все плагины и виджеты стартуют заново с новым кодом. Это намеренно «грубый», но предсказуемый механизм: не бывает ситуации, когда виджет остаётся на старой версии зависимости. Удаление папки плагина убирает виджет с рабочего стола так же, без перезапуска Haze.

## Чего плагин не может

- Грузить удалённый JavaScript (`script-src` закрыт: `import` только из своей папки на диске), использовать `eval` и Node.js — защита Electron остаётся включённой.
- Читать файлы за пределами своих ресурсов без явного действия пользователя (диалоги выбора — через мост `window.cozy`).

Всё остальное — сеть в любом виде, сложные интерфейсы, свои API и авторизации — полностью на стороне плагина и его автора.

## Чек-лист перед публикацией

1. `esc()` для пользовательских строк в `innerHTML` (eslint подскажет).
2. Таймеры и подписки сняты в `destroy()`.
3. Частый опрос — из `update("tick")` или на `setInterval` с разумным интервалом.
4. `key` настроек не переименовываются между версиями (миграций нет).
5. `haze`-диапазон указан, `version` поднята.
6. Токены не хранятся в коде — только в настройках плагина.

Как прислать плагин в проект: папка в `examples/plugins/`, PR без правок ядра.

Примеры для авторов — в `examples/plugins/`. Среди них `net-test` — наглядная E2E-батарея открытой сети: 12 проверок (методы и токены, HTTP-ошибки как ответы, бинарные тела, редирект с итоговым URL, compat-fetch, прямой fetch из рендерера, WebSocket, таймаут) с локальным сервером `server.cjs` и инструкцией в README.
