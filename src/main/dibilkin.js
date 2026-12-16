// Дебилкин: клиент публичного API v1 панели (docs/DIBILKIN_INTEGRATION_PLAN.md,
// VinylRUS/dibilkinbot docs/API_HAZE.md). Работает только в главном процессе:
// токен хранится здесь же, зашифрованным через Electron safeStorage, и не
// покидает модуль — ни в IPC, ни в settings.json, ни в логах.
//
// POST-тела — application/x-www-form-urlencoded (API не принимает JSON).
// Автоповторов POST нет: повторный клик не должен запустить второй сбор.
// Баланс кэшируется на ~60 секунд; одинаковые GET дедуплицируются.

const fs = require("node:fs");
const path = require("node:path");

const TOKEN_FILE = "dibilkin-token.bin"; // в userData, рядом с settings.json
const BALANCE_TTL = 60e3; // план: опрос баланса не чаще раза в минуту
const REQUEST_TIMEOUT = 15000;
const MAX_URL = 2048;
const MAX_TOKEN = 256;

const SCOPES = ["honey:balance", "movienight:manage", "movienight:backlog", "movienight:wishlist", "quotes:add"];

// Electron доступен только в приложении; в тестах зависимости внедряются.
function electronApi() {
  try {
    return require("electron");
  } catch {
    return null;
  }
}

// Сеть — через стек Chromium (системные сертификаты и прокси), как в weather.js.
function httpFetch(url, init) {
  const e = electronApi();
  return e?.net?.fetch ? e.net.fetch(url, init) : fetch(url, init);
}

// ── Чистые функции (экспортируются для тестов) ─────────────────────────────

const str = (v, d = "") => (typeof v === "string" ? v : d);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const isPlain = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

const isLoopback = (host) => host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";

/**
 * Адрес панели: https (http — только loopback), без логина/пароля, без
 * запроса и фрагмента, без хвостовых «/». Схему https добавляем сами, если
 * её не написали. Возвращает нормализованную строку или бросает понятную
 * ошибку.
 */
function checkPanelUrl(raw) {
  let u = str(raw).trim();
  if (u.length > MAX_URL) throw new Error("Дебилкин: адрес панели слишком длинный");
  // Чужая схема (ftp:// и т.п.) не должна подсовываться под https-префикс
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(u) && !/^https?:\/\//i.test(u)) {
    throw new Error("Дебилкин: адрес панели должен начинаться с https://");
  }
  if (u && !/^https?:\/\//i.test(u)) u = `https://${u}`;
  let url;
  try {
    url = new URL(u);
  } catch {
    throw new Error("Дебилкин: не похоже на адрес панели");
  }
  if (url.protocol !== "https:" && !isLoopback(url.hostname)) {
    throw new Error("Дебилкин: адрес панели должен начинаться с https://");
  }
  if (url.username || url.password) throw new Error("Дебилкин: в адресе не должно быть логина и пароля");
  return (url.origin + url.pathname).replace(/\/+$/, "");
}

/** Токен — просто строка без пробелов и управляющих символов (формат знает панель). */
function checkToken(raw) {
  const t = str(raw).trim();
  if (!t || t.length > MAX_TOKEN || /[\s\u0000-\u001f]/.test(t)) throw new Error("Дебилкин: некорректный токен");
  return t;
}

/** Тело form-urlencoded: URLSearchParams кодирует UTF-8 как положено. */
const formBody = (fields) => new URLSearchParams(fields).toString();

/** Скopes могут прийти массивом или строкой через запятую. */
function normalizeScopes(v) {
  const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [];
  return [...new Set(list.map((s) => str(s).trim()).filter(Boolean))];
}

/** GET /me → безопасные поля для renderer (никаких токенов). */
function normalizeAccount(j) {
  return {
    username: str(j?.username, ""),
    discordId: j?.discord_id == null ? "" : String(j.discord_id),
    guildId: j?.guild_id == null ? "" : String(j.guild_id),
    scopes: normalizeScopes(j?.scopes),
  };
}

/** Баланс: `balance` и `honey` — синонимы; `level` может отсутствовать. */
function normalizeBalance(j) {
  const level = isPlain(j?.level)
    ? {
        level: num(j.level.level),
        progress: num(j.level.progress),
        step: num(j.level.step),
        nextAt: num(j.level.next_at),
        totalEarned: num(j.level.total_earned),
      }
    : null;
  return { balance: num(j?.balance) ?? num(j?.honey), level };
}

/** POST /movienight/start → { collectionId, maxPerUser, mode }. */
function normalizeStart(j) {
  return { collectionId: num(j?.collection_id), maxPerUser: num(j?.max_per_user), mode: str(j?.mode, "") };
}

/**
 * Ответ с ошибкой: JSON с полем `error` (для wishlist-конфликтов ещё
 * `error_code`), но может прийти и не-JSON — FastAPI отдаёт и голый текст.
 */
function parseErrorBody(text) {
  try {
    const j = JSON.parse(text);
    if (isPlain(j)) return { error: str(j.error), errorCode: str(j.error_code), title: str(j.title) };
  } catch {
    // не JSON — ниже вернём текст как есть
  }
  return { error: "", errorCode: "", title: str(text).slice(0, 200).trim() };
}

const KNOWN_ERRORS = {
  "title required": "не указано название фильма",
  "author and text required": "нужны и автор, и текст цитаты",
  "user not identified": "панель не смогла определить аккаунт",
  unauthorized: "панель не увидела заголовок авторизации",
  invalid_token: "токен неверен или отозван",
  insufficient_scope: "у токена нет нужного права (scope)",
  "already in backlog": "уже есть в бэклоге",
  already_in_other_watchlist: "фильм уже добавил в список желаемого кто-то другой",
  already_yours: "фильм уже в вашем списке желаемого",
  rate_limited: "слишком часто — лимит 60 запросов в минуту, подождите немного",
  "failed to add": "ошибка на стороне панели при добавлении",
};

/**
 * HTTP-код + тело ошибки → одна строка для пользователя. Токена в тексте
 * не бывает: он ходил только в заголовке, который сюда не попадает.
 */
function apiError(status, body) {
  const known = body.error && KNOWN_ERRORS[body.error];
  if (known) {
    let msg = `Дебилкин: ${known}`;
    if ((body.error === "already in backlog" || body.errorCode === "already_yours") && body.title) msg += ` — «${body.title}»`;
    return { code: body.errorCode || body.error, message: msg };
  }
  let msg;
  if (status === 422) msg = "Дебилкин: панель не приняла параметры (422) — проверьте значения";
  else if (status === 404) msg = "Дебилкин: по этому адресу нет API (404) — проверьте адрес панели";
  else if (status === 400) msg = `Дебилкин: неверный запрос (400)${body.error ? `: ${body.error}` : body.title ? `: ${body.title}` : ""}`;
  else if (status === 500) msg = "Дебилкин: внутренняя ошибка панели (500)";
  else if (body.error || body.title) msg = `Дебилкин: ${body.error || body.title} (HTTP ${status})`;
  else msg = `Дебилкин: HTTP ${status}${body.title ? ` — ${body.title}` : ""}`;
  return { code: body.errorCode, message: msg };
}

// ── Валидация параметров действий (второй рубеж после renderer) ────────────

function checkMovieNight({ maxPerUser, mode } = {}) {
  // как в API: max_per_user по умолчанию 5, mode — wheel
  const n = Math.round(Number(maxPerUser ?? 5));
  if (!Number.isFinite(n) || n < 1 || n > 10) throw new Error("Дебилкин: фильмов на участника — целое от 1 до 10");
  const m = str(mode, "wheel");
  if (m !== "wheel" && m !== "tournament") throw new Error("Дебилкин: режим сбора — wheel или tournament");
  return { max_per_user: n, mode: m };
}

function checkTitle(raw) {
  const t = str(raw).trim();
  if (!t) throw new Error("Дебилкин: введите название фильма");
  if (t.length > 200) throw new Error("Дебилкин: название длиннее 200 символов");
  return t;
}

function checkQuote(author, text) {
  const a = str(author).trim();
  const t = str(text).trim();
  if (!a || a.length > 100) throw new Error("Дебилкин: автор цитаты — до 100 символов");
  if (!t || t.length > 1000) throw new Error("Дебилкин: текст цитаты — до 1000 символов");
  return { author: a, text: t };
}

// ── Хранилище (создаётся из main.js; в тестах — с внедрёнными моками) ─────

/**
 * createDibilkin({ settings, onChange, logError, fetchImpl?, safeStorage?,
 * userDataDir? }). settings — модуль src/main/settings (get/update);
 * onChange(state) зовётся при смене подключения (broadcast в main.js);
 * logError — писатель errors.log. Всё сетевое живёт только здесь.
 */
function createDibilkin(opts = {}) {
  const settingsApi = opts.settings || { get: () => ({}), update: () => {} };
  const onChange = opts.onChange || (() => {});
  const logError = opts.logError || (() => {});
  const fetchImpl = opts.fetchImpl || httpFetch;
  const safeStorage = () => (opts.safeStorage !== undefined ? opts.safeStorage : electronApi()?.safeStorage || null);
  const userData = () => (opts.userDataDir !== undefined ? opts.userDataDir : userDirOf());
  function userDirOf() {
    const e = electronApi();
    return e?.app?.getPath ? e.app.getPath("userData") : null;
  }

  let token = ""; // живёт только здесь, в памяти main-процесса
  let revoked = false; // 401 от панели: токен умер, нужно переподключение
  let account = null;
  let balance = null;
  let balanceAt = 0;
  const shared = new Map(); // GET-ключ → общий promise (одинаковые GET не дублируются)
  const busy = new Map(); // POST-ключ → идёт запрос (повторный клик не шлёт второй POST)

  const panelOf = () => str(settingsApi.get()?.dibilkin?.panel).trim();
  const connected = () => Boolean(token) && Boolean(panelOf()) && !revoked;
  const notConnected = () => ({
    ok: false,
    error: revoked ? "Дебилкин: токен неверен или отозван — подключите заново в настройках" : "Дебилкин: интеграция не подключена",
  });

  function tokenFile() {
    const dir = userData();
    return dir ? path.join(dir, TOKEN_FILE) : null;
  }

  /** Зашифрованный токен с диска; повреждённый файл удаляется молча. */
  function readToken() {
    const f = tokenFile();
    if (!f) return "";
    try {
      const raw = fs.readFileSync(f);
      const ss = safeStorage();
      if (!ss) return "";
      // Синхронный API Electron safeStorage (до Electron 46): decryptString
      // бросает исключение на чужом/повреждённом шифротексте — как DPAPI.
      const text = ss.decryptString(Buffer.from(raw));
      return typeof text === "string" ? text : "";
    } catch {
      try {
        fs.rmSync(f, { force: true });
      } catch {
        // файл недоступен — при следующем запуске попробуем снова
      }
      return "";
    }
  }

  /** Токен не ходит открытым текстом: адрес — только https (http — loopback). */
  function request(panel, pathname, { method = "GET", fields = null } = {}) {
    const init = {
      method,
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT),
    };
    if (fields) {
      init.headers["Content-Type"] = "application/x-www-form-urlencoded";
      init.body = formBody(fields);
    }
    return fetchImpl(`${panel}${pathname}`, init);
  }

  /** Ответ → JSON-объект или null (не-JSON тело не считается ошибкой запроса). */
  async function jsonOf(res) {
    const text = await res.text().catch(() => "");
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  /**
   * Общий запрос к API. panelOverride — адрес из формы при подключении,
   * probe — проверочный запрос, не меняющий состояние подключения.
   */
  async function call(pathname, { method = "GET", fields = null, panelOverride = null, probe = false } = {}) {
    const panel = panelOverride ?? panelOf();
    if (!token || !panel || (!probe && !connected())) return notConnected();
    let res;
    try {
      res = await request(panel, pathname, { method, fields });
    } catch (e) {
      const cause = e?.cause?.message || e?.message || String(e);
      return { ok: false, error: `Дебилкин: не удалось связаться с панелью (${cause})` };
    }
    if (res.ok) {
      const j = await jsonOf(res);
      if (!isPlain(j)) return { ok: false, error: "Дебилкин: панель ответила не-JSON — проверьте адрес панели" };
      return { ok: true, data: j };
    }
    const text = await res.text().catch(() => "");
    const err = apiError(res.status, parseErrorBody(text));
    if (res.status === 401) {
      revoked = true;
      logError("dibilkin", "токен отклонён панелью (401)");
      if (!probe) onChange(state());
    } else {
      logError("dibilkin", err.message);
    }
    return { ok: false, error: err.message, errorCode: err.code };
  }

  /** Состояние для renderer: без токена — только то, что можно показывать. */
  function state() {
    const p = panelOf();
    return {
      connected: connected(),
      revoked,
      panel: p,
      account: account && (connected() || revoked) ? account : null,
      scopes: SCOPES.map((s) => ({ scope: s, granted: account ? account.scopes.includes(s) : null })),
    };
  }

  // ── действия ──

  /** Проверить и подключить: адрес + токен → /me → токен на диск (зашифрованный). */
  async function connect(panelRaw, tokenRaw) {
    // ошибки валидации — как обычный неуспех, чтобы IPC не бросал исключение
    let panel;
    let newToken;
    try {
      panel = checkPanelUrl(panelRaw);
      newToken = checkToken(tokenRaw);
    } catch (e) {
      return { ok: false, error: e.message };
    }
    const ss = safeStorage();
    const dir = userData();
    if (!ss || !dir || !ss.isEncryptionAvailable?.()) {
      return { ok: false, error: "Дебилкин: шифрование недоступно — токен сохранить нельзя (safeStorage/DPAPI)" };
    }

    // проверка токена настоящим запросом; прежнее подключение остаётся, если
    // новое не прошло
    const prevToken = token;
    const prevRevoked = revoked;
    token = newToken;
    const probe = await call("/api/v1/me", { panelOverride: panel, probe: true });
    if (!probe.ok) {
      token = prevToken;
      revoked = prevRevoked;
      return probe;
    }
    account = normalizeAccount(probe.data);

    // на диск — зашифрованным; в settings.json — только адрес панели
    try {
      const buf = ss.encryptString(newToken);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(tokenFile(), Buffer.from(buf));
    } catch (e) {
      token = prevToken;
      revoked = prevRevoked;
      logError("dibilkin", `не удалось сохранить токен (${e.code || e.message})`);
      return { ok: false, error: "Дебилкин: не удалось сохранить токен на диск" };
    }
    settingsApi.update({ dibilkin: { panel } });
    balance = null;
    balanceAt = 0;
    revoked = false;
    onChange(state());
    return { ok: true, account, scopes: state().scopes };
  }

  /** Отключить: зашифрованный токен — в никуда, адрес — из настроек. */
  function disconnect() {
    const f = tokenFile();
    if (f) {
      try {
        fs.rmSync(f, { force: true });
      } catch (e) {
        logError("dibilkin", `не удалось удалить файл токена (${e.code || e.message})`);
      }
    }
    token = "";
    revoked = false;
    account = null;
    balance = null;
    balanceAt = 0;
    settingsApi.update({ dibilkin: { panel: "" } });
    onChange(state());
    return { ok: true };
  }

  /** /me: при подключении и по кнопке «Проверить соединение» (refresh=true). */
  function getAccount(refresh = false) {
    const key = "me";
    if (shared.has(key)) return shared.get(key);
    const run = (async () => {
      if (!connected()) return notConnected();
      if (account && !refresh) return { ok: true, account };
      const r = await call("/api/v1/me");
      if (!r.ok) return r;
      account = normalizeAccount(r.data);
      onChange(state());
      return { ok: true, account };
    })().finally(() => shared.delete(key));
    shared.set(key, run);
    return run;
  }

  /** Баланс с кэшем ~60 с; параллельные запросы — один и тот же promise. */
  function getBalance(force = false) {
    const key = "balance";
    if (shared.has(key)) return shared.get(key);
    const run = (async () => {
      if (!connected()) return notConnected();
      if (!force && balance && Date.now() - balanceAt < BALANCE_TTL) return { ok: true, balance, cached: true };
      const r = await call("/api/v1/honey/balance");
      if (!r.ok) return r;
      balance = normalizeBalance(r.data);
      balanceAt = Date.now();
      return { ok: true, balance };
    })().finally(() => shared.delete(key));
    shared.set(key, run);
    return run;
  }

  /** POST-действия: пока запрос идёт, повторный клик не отправляет второй. */
  function action(key, pathname, build) {
    if (busy.has(key)) return Promise.resolve({ ok: false, error: "Дебилкин: запрос уже выполняется — подождите" });
    let fields;
    try {
      fields = build();
    } catch (e) {
      return Promise.resolve({ ok: false, error: e.message });
    }
    const run = (async () => {
      const r = await call(pathname, { method: "POST", fields });
      if (!r.ok) return r;
      return { ok: true, data: r.data, start: key === "start" ? normalizeStart(r.data) : undefined };
    })().finally(() => busy.delete(key));
    busy.set(key, run);
    return run;
  }

  const startMovieNight = (params) => action("start", "/api/v1/movienight/start", () => checkMovieNight(params));
  const addBacklog = (title) => action("backlog", "/api/v1/movienight/backlog", () => ({ title: checkTitle(title) }));
  const addWishlist = (title) => action("wishlist", "/api/v1/movienight/wishlist", () => ({ title: checkTitle(title) }));
  const addQuote = (author, text) => action("quote", "/api/v1/quotes", () => checkQuote(author, text));

  /** При старте: адрес в настройках + читаемый токен на диске. */
  function init() {
    if (!panelOf()) return state();
    try {
      token = checkToken(readToken());
    } catch {
      token = "";
    }
    return state();
  }

  return { init, state, status: state, connect, disconnect, getAccount, getBalance, startMovieNight, addBacklog, addWishlist, addQuote };
}

module.exports = {
  createDibilkin,
  checkPanelUrl,
  checkToken,
  checkMovieNight,
  checkTitle,
  checkQuote,
  formBody,
  normalizeAccount,
  normalizeBalance,
  normalizeStart,
  normalizeScopes,
  parseErrorBody,
  apiError,
  SCOPES,
};
