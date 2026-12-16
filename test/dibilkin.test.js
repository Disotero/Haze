// node --test: клиент API Дебилкина (src/main/dibilkin.js) против мок-панели.
// Никаких настоящих токенов и сетевых запросов; safeStorage, настройки и
// fetch внедряются моками. Проверяются: разбор ответов, form-urlencoded,
// лимиты полей, нормализация ошибок, отсутствие токена в renderer-данных,
// удаление токена при отключении, защита от двойного POST и отсутствие
// фонового опроса.

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const db = require("../src/main/dibilkin");

const TOKEN = "dib_ABCDEFGHIJKLMNOPQRST_MNOPQRSTUVWXYZabc";
const PANEL = "https://panel.example.com";

/** Мок-панель: маршруты «METHOD /path» → { status, body } или функция. */
function panelMock(routes) {
  const calls = [];
  const respond = (status, body) => ({ ok: status < 300, status, text: async () => body });
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    const call = { url, init, path: u.pathname, method: init.method || "GET" };
    calls.push(call);
    let route = routes[`${call.method} ${u.pathname}`];
    if (typeof route === "function") route = await route(call);
    if (!route) return respond(404, JSON.stringify({ detail: "Not Found" }));
    if (typeof route.text === "function") return route; // готовый ответ
    return respond(route.status ?? 200, typeof route.body === "string" ? route.body : JSON.stringify(route.body));
  };
  return { fetchImpl, calls };
}

/** Хранение: temp-каталог, настройки в памяти, мок safeStorage. */
function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haze-dib-"));
  const state = { dibilkin: { panel: "" } };
  const safeStorage = {
    isEncryptionAvailable: () => true,
    // Реальные имена методов Electron safeStorage (синхронные, до Electron 46).
    // decryptString бросает исключение на чужом/повреждённом шифротексте —
    // как настоящий DPAPI: «enc:» здесь имитирует структуру шифроблока.
    encryptString: (s) => Buffer.from(`enc:${s}`),
    decryptString: (b) => {
      const s = b.toString();
      if (!s.startsWith("enc:")) throw new Error("Failed to decrypt");
      return s.replace(/^enc:/, "");
    },
  };
  const changes = [];
  const errors = [];
  return {
    dir,
    state,
    safeStorage,
    changes,
    errors,
    settingsApi: {
      get: () => state,
      update: (patch) => Object.assign(state, patch),
    },
  };
}

function makeDibilkin(routes) {
  const store = makeStore();
  const { fetchImpl, calls } = panelMock(routes);
  const api = db.createDibilkin({
    settings: store.settingsApi,
    safeStorage: store.safeStorage,
    userDataDir: store.dir,
    fetchImpl,
    onChange: (st) => store.changes.push(st),
    logError: (kind, msg) => store.errors.push(`${kind}: ${msg}`),
  });
  return { api, store, calls };
}

const meOk = () => ({
  status: 200,
  body: { ok: true, discord_id: "123456789012345678", username: "Dizotero", guild_id: 987654321, scopes: ["honey:balance", "quotes:add"] },
});

test.after(() => {
  for (const d of fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("haze-dib-"))) {
    try {
      fs.rmSync(path.join(os.tmpdir(), d), { recursive: true, force: true });
    } catch {
      // уже убран
    }
  }
});

// ── Чистые функции ──────────────────────────────────────────────────────

test("checkPanelUrl: https добавляется, http только loopback, слэши срезаются", () => {
  assert.strictEqual(db.checkPanelUrl("panel.example.com"), "https://panel.example.com");
  assert.strictEqual(db.checkPanelUrl("https://panel.example.com/"), "https://panel.example.com");
  assert.strictEqual(db.checkPanelUrl("http://localhost:8080/"), "http://localhost:8080");
  assert.strictEqual(db.checkPanelUrl("http://127.0.0.1:9000"), "http://127.0.0.1:9000");
  assert.throws(() => db.checkPanelUrl("http://panel.example.com"), /https/);
  assert.throws(() => db.checkPanelUrl("ftp://panel.example.com"), /https/);
  assert.throws(() => db.checkPanelUrl("https://u:p@panel.example.com"), /логина/);
  assert.throws(() => db.checkPanelUrl("https://" + "a".repeat(2100) + ".ru"), /длинный/);
  assert.throws(() => db.checkPanelUrl("   "), /не похоже/);
});

test("валидация параметров: max_per_user 1–10, mode, длины полей", () => {
  assert.deepStrictEqual(db.checkMovieNight({ maxPerUser: 5, mode: "wheel" }), { max_per_user: 5, mode: "wheel" });
  assert.deepStrictEqual(db.checkMovieNight({ maxPerUser: 3.4, mode: "tournament" }), { max_per_user: 3, mode: "tournament" });
  assert.deepStrictEqual(db.checkMovieNight({}), { max_per_user: 5, mode: "wheel" }); // дефолты API
  assert.throws(() => db.checkMovieNight({ maxPerUser: 0 }), /от 1 до 10/);
  assert.throws(() => db.checkMovieNight({ maxPerUser: 11 }), /от 1 до 10/);
  assert.throws(() => db.checkMovieNight({ maxPerUser: 5, mode: "roulette" }), /wheel или tournament/);
  assert.throws(() => db.checkTitle(""), /название/);
  assert.throws(() => db.checkTitle("ф".repeat(201)), /200/);
  assert.strictEqual(db.checkTitle("  Дюна 2 "), "Дюна 2");
  assert.throws(() => db.checkQuote("", "текст"), /автор/);
  assert.throws(() => db.checkQuote("а".repeat(101), "текст"), /100/);
  assert.throws(() => db.checkQuote("автор", "т".repeat(1001)), /1000/);
});

test("formBody кодирует поля как form-urlencoded, кириллицу — процентами", () => {
  assert.strictEqual(db.formBody({ max_per_user: 5, mode: "wheel" }), "max_per_user=5&mode=wheel");
  assert.strictEqual(db.formBody({ title: "Дюна" }), "title=" + encodeURIComponent("Дюна"));
  // пробел — «+», амперсанд экранируется: как положено в form-urlencoded
  assert.strictEqual(db.formBody({ author: "a b", text: "x&y" }), "author=a+b&text=x%26y");
});

test("normalizeAccount и normalizeBalance: синонимы, scopes строкой, level может отсутствовать", () => {
  const acc = db.normalizeAccount({ username: "VinylRUS", discord_id: 1, guild_id: 2, scopes: "honey:balance, quotes:add" });
  assert.deepStrictEqual(acc, { username: "VinylRUS", discordId: "1", guildId: "2", scopes: ["honey:balance", "quotes:add"] });
  const empty = db.normalizeAccount({ ok: true });
  assert.deepStrictEqual(empty, { username: "", discordId: "", guildId: "", scopes: [] });

  assert.deepStrictEqual(db.normalizeBalance({ balance: 1250, honey: 1250, level: { total_earned: 8300, level: 8, progress: 300, step: 1000, next_at: 700 } }), {
    balance: 1250,
    level: { level: 8, progress: 300, step: 1000, nextAt: 700, totalEarned: 8300 },
  });
  assert.deepStrictEqual(db.normalizeBalance({ honey: 42 }), { balance: 42, level: null });
  assert.deepStrictEqual(db.normalizeBalance({ ok: true, level: null }), { balance: null, level: null });
  assert.strictEqual(db.normalizeBalance({ balance: "много" }).balance, null);
});

test("parseErrorBody: JSON с error/error_code/title и не-JSON текст", () => {
  assert.deepStrictEqual(db.parseErrorBody('{"error":"already_yours","error_code":"already_yours","title":"Дюна"}'), {
    error: "already_yours",
    errorCode: "already_yours",
    title: "Дюна",
  });
  assert.deepStrictEqual(db.parseErrorBody("Internal Server Error"), { error: "", errorCode: "", title: "Internal Server Error" });
  assert.deepStrictEqual(db.parseErrorBody("not json at all"), { error: "", errorCode: "", title: "not json at all" });
});

test("apiError: понятные тексты для известных кодов, без токена", () => {
  const cases = [
    [401, { error: "invalid_token" }, "токен неверен или отозван"],
    [403, { error: "insufficient_scope" }, "нет нужного права"],
    [409, { error: "already in backlog", title: "Интерстеллар" }, "уже есть в бэклоге — «Интерстеллар»"],
    [409, { error: "already_yours", error_code: "already_yours", title: "Дюна" }, "уже в вашем списке"],
    [429, { error: "rate_limited" }, "60 запросов в минуту"],
    [500, { error: "failed to add" }, "ошибка на стороне панели"],
    [400, { error: "title required" }, "не указано название"],
    [422, { detail: [] }, "не приняла параметры (422)"],
    [404, {}, "нет API (404)"],
  ];
  for (const [status, body, expect] of cases) {
    const msg = db.apiError(status, body).message;
    assert.ok(msg.includes(expect), `${status}: «${msg}» не содержит «${expect}»`);
    assert.ok(!msg.includes(TOKEN));
  }
});

// ── Подключение ─────────────────────────────────────────────────────────

test("connect: /me с Bearer, токен на диске зашифрован, в settings только адрес", async () => {
  const { api, store, calls } = makeDibilkin({ "GET /api/v1/me": meOk() });
  const r = await api.connect(PANEL, TOKEN);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.account.username, "Dizotero");
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.ok(calls[0].url.startsWith(PANEL));

  const raw = fs.readFileSync(path.join(store.dir, "dibilkin-token.bin"), "utf8");
  assert.strictEqual(raw, `enc:${TOKEN}`); // на диске — только через encryptString

  assert.strictEqual(store.state.dibilkin.panel, PANEL);
  const st = api.status();
  assert.strictEqual(st.connected, true);
  assert.strictEqual(st.revoked, false);
  assert.strictEqual(st.account.username, "Dizotero");
  // renderer-видимое состояние не содержит токен
  assert.ok(!JSON.stringify(st).includes(TOKEN));
  assert.ok(!JSON.stringify(store.state).includes(TOKEN));
});

test("connect с неверным токеном: 401, токен не сохраняется, состояние не портится", async () => {
  const { api, store, calls } = makeDibilkin({ "GET /api/v1/me": { status: 401, body: { error: "invalid_token" } } });
  const r = await api.connect(PANEL, "dib_BADTOKEN_BADTOKEN_BADTOKEN");
  assert.strictEqual(r.ok, false);
  assert.ok(r.error.includes("токен неверен или отозван"));
  assert.strictEqual(calls.length, 1);
  assert.ok(!fs.existsSync(path.join(store.dir, "dibilkin-token.bin")));
  assert.strictEqual(api.status().connected, false);
});

test("без safeStorage подключение отказывает заранее и ничего не шлёт", async () => {
  const store = makeStore();
  const { fetchImpl, calls } = panelMock({ "GET /api/v1/me": meOk() });
  const api = db.createDibilkin({
    settings: store.settingsApi,
    safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.of() },
    userDataDir: store.dir,
    fetchImpl,
    onChange: () => {},
    logError: () => {},
  });
  const r = await api.connect(PANEL, TOKEN);
  assert.strictEqual(r.ok, false);
  assert.ok(r.error.includes("шифрование недоступно"));
  assert.strictEqual(calls.length, 0); // без запросов
  assert.ok(!fs.existsSync(path.join(store.dir, "dibilkin-token.bin")));
});

test("connect не принимает мусорный токен и плохой адрес", async () => {
  const { api, calls } = makeDibilkin({ "GET /api/v1/me": meOk() });
  assert.strictEqual((await api.connect(PANEL, "dib_ABCDEF ABCDEF")).ok, false); // пробел внутри
  assert.strictEqual((await api.connect(PANEL, "x".repeat(300))).ok, false); // длиннее 256
  assert.strictEqual((await api.connect(PANEL, "")).ok, false);
  assert.strictEqual((await api.connect("не адрес", TOKEN)).ok, false);
  assert.strictEqual((await api.connect("ftp://panel.example.com", TOKEN)).ok, false);
  assert.strictEqual((await api.connect("http://notlocalhost", TOKEN)).ok, false);
  assert.strictEqual(calls.length, 0); // без запросов
});

// ── Жизненный цикл: перезапуск приложения и повреждённый токен ──────────

test("перезапуск приложения: init() восстанавливает подключение из файла токена", async () => {
  const store = makeStore();
  const { fetchImpl, calls } = panelMock({
    "GET /api/v1/me": meOk(),
    "GET /api/v1/honey/balance": { status: 200, body: { ok: true, honey: 1250 } },
  });
  const first = db.createDibilkin({
    settings: store.settingsApi,
    safeStorage: store.safeStorage,
    userDataDir: store.dir,
    fetchImpl,
    onChange: (st) => store.changes.push(st),
    logError: () => {},
  });
  assert.strictEqual((await first.connect(PANEL, TOKEN)).ok, true);
  const file = path.join(store.dir, "dibilkin-token.bin");
  assert.ok(fs.existsSync(file));

  // «Перезапуск»: новый экземпляр клиента с тем же userData, настройками и
  // safeStorage, но пустой памятью — как у свежего процесса приложения.
  const second = db.createDibilkin({
    settings: store.settingsApi,
    safeStorage: store.safeStorage,
    userDataDir: store.dir,
    fetchImpl,
    onChange: () => {},
    logError: () => {},
  });
  assert.strictEqual(second.status().connected, false); // до init() ничего нет

  const st = second.init();
  assert.strictEqual(st.connected, true);
  assert.strictEqual(st.panel, PANEL);
  assert.strictEqual(st.account, null); // /me ещё не запрашивали
  assert.ok(fs.existsSync(file)); // токен не удалён и не потерян

  // восстановленное подключение работает: запрос идёт с прежним токеном
  const r = await second.getBalance(true);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.balance.balance, 1250);
  assert.strictEqual(calls.at(-1).init.headers.Authorization, `Bearer ${TOKEN}`);
  // токен живёт в памяти main-процесса и не утекает в renderer-состояние
  assert.ok(!JSON.stringify(second.status()).includes(TOKEN));
});

test("повреждённый файл токена: init() не падает, файл удалён, можно переподключиться", async () => {
  const store = makeStore();
  const { fetchImpl, calls } = panelMock({ "GET /api/v1/me": meOk() });
  store.state.dibilkin.panel = PANEL; // адрес панели пережил перезапуск
  // мусор вместо шифроблока: настоящий DPAPI на таком бросает исключение
  fs.writeFileSync(path.join(store.dir, "dibilkin-token.bin"), Buffer.from([0xd4, 0x21, 0x00, 0x9f, 0x7b, 0x1c]));

  const api = db.createDibilkin({
    settings: store.settingsApi,
    safeStorage: store.safeStorage,
    userDataDir: store.dir,
    fetchImpl,
    onChange: () => {},
    logError: () => {},
  });
  const st = api.init();
  assert.strictEqual(st.connected, false);
  assert.ok(!fs.existsSync(path.join(store.dir, "dibilkin-token.bin"))); // битый файл удалён
  assert.strictEqual(calls.length, 0); // в сеть при старте не ходим
  assert.strictEqual(store.state.dibilkin.panel, PANEL); // адрес не тронут

  // и обычное подключение после этого работает
  assert.strictEqual((await api.connect(PANEL, TOKEN)).ok, true);
  assert.ok(fs.existsSync(path.join(store.dir, "dibilkin-token.bin")));
});

// ── Баланс и кэш ───────────────────────────────────────────────────────

test("баланс: разбор, кэш 60 с, force обновляет, одинаковые GET дедуплицируются", async () => {
  const { api, calls } = makeDibilkin({
    "GET /api/v1/me": meOk(),
    "GET /api/v1/honey/balance": {
      status: 200,
      body: { ok: true, balance: 1250, honey: 1250, level: { total_earned: 8300, level: 8, progress: 300, step: 1000, next_at: 700 } },
    },
  });
  await api.connect(PANEL, TOKEN);

  const r1 = await api.getBalance();
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.balance.balance, 1250);
  assert.strictEqual(r1.balance.level.nextAt, 700);

  await api.getBalance(); // из кэша
  await api.getBalance();
  assert.strictEqual(calls.filter((c) => c.path === "/api/v1/honey/balance").length, 1);

  await api.getBalance(true); // force
  assert.strictEqual(calls.filter((c) => c.path === "/api/v1/honey/balance").length, 2);

  // два одинаковых запроса одновременно → один fetch
  const [a, b] = await Promise.all([api.getBalance(true), api.getBalance(true)]);
  assert.strictEqual(a.balance.balance, b.balance.balance);
  assert.strictEqual(calls.filter((c) => c.path === "/api/v1/honey/balance").length, 3);
});

test("баланс без level и с null-полями не ломается", async () => {
  const { api } = makeDibilkin({
    "GET /api/v1/me": meOk(),
    "GET /api/v1/honey/balance": { status: 200, body: { ok: true, honey: 7 } },
  });
  await api.connect(PANEL, TOKEN);
  const r = await api.getBalance();
  assert.strictEqual(r.balance.balance, 7);
  assert.strictEqual(r.balance.level, null);
});

// ── POST: тело и защита от двойного клика ──────────────────────────────

test("start: form-urlencoded с max_per_user и mode; ответ нормализуется", async () => {
  const { api, calls } = makeDibilkin({
    "GET /api/v1/me": meOk(),
    "POST /api/v1/movienight/start": { status: 200, body: { ok: true, collection_id: 42, max_per_user: 5, mode: "wheel", started_by: 1 } },
  });
  await api.connect(PANEL, TOKEN);
  const r = await api.startMovieNight({ maxPerUser: 5, mode: "wheel" });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.start, { collectionId: 42, maxPerUser: 5, mode: "wheel" });

  const call = calls.find((c) => c.path === "/api/v1/movienight/start");
  assert.strictEqual(call.init.headers["Content-Type"], "application/x-www-form-urlencoded");
  assert.strictEqual(call.init.body, "max_per_user=5&mode=wheel");
});

test("backlog/wishlist/quote: правильные тела, кириллица, Authorization", async () => {
  const { api, calls } = makeDibilkin({
    "GET /api/v1/me": meOk(),
    "POST /api/v1/movienight/backlog": { status: 200, body: { ok: true, title: "Интерстеллар" } },
    "POST /api/v1/movienight/wishlist": { status: 200, body: { ok: true, id: 17, title: "Дюна" } },
    "POST /api/v1/quotes": { status: 200, body: { ok: true, id: 512, author: "VinylRUS" } },
  });
  await api.connect(PANEL, TOKEN);

  assert.strictEqual((await api.addBacklog("Интерстеллар")).ok, true);
  assert.strictEqual((await api.addWishlist("Дюна")).ok, true);
  assert.strictEqual((await api.addQuote("VinylRUS", "Работает — не трогай")).ok, true);

  const bodies = calls.filter((c) => c.method === "POST").map((c) => c.init.body);
  const enc = (o) => new URLSearchParams(o).toString();
  assert.deepStrictEqual(bodies, [enc({ title: "Интерстеллар" }), enc({ title: "Дюна" }), enc({ author: "VinylRUS", text: "Работает — не трогай" })]);
  for (const c of calls.filter((c) => c.method === "POST")) {
    assert.strictEqual(c.init.headers.Authorization, `Bearer ${TOKEN}`);
    assert.ok(!c.init.body.includes(TOKEN)); // токен не в теле
  }
});

test("повторный клик не отправляет второй POST, пока идёт первый", async () => {
  let later;
  const slow = new Promise((r) => (later = r));
  const { api, calls } = makeDibilkin({
    "GET /api/v1/me": meOk(),
    "POST /api/v1/movienight/backlog": async () => {
      await slow;
      return { status: 200, body: { ok: true, title: "x" } };
    },
  });
  await api.connect(PANEL, TOKEN);
  const first = api.addBacklog("Медленный фильм");
  const second = await api.addBacklog("Медленный фильм 2"); // пока первый в полёте
  assert.strictEqual(second.ok, false);
  assert.ok(second.error.includes("уже выполняется"));
  later();
  assert.strictEqual((await first).ok, true);
  assert.strictEqual(calls.filter((c) => c.method === "POST").length, 1);
});

test("пустые и слишком длинные поля не доходят до сети", async () => {
  const { api, calls } = makeDibilkin({ "GET /api/v1/me": meOk() });
  await api.connect(PANEL, TOKEN);
  assert.strictEqual((await api.addBacklog("")).ok, false);
  assert.strictEqual((await api.addBacklog("ф".repeat(201))).ok, false);
  assert.strictEqual((await api.addWishlist(" ")).ok, false);
  assert.strictEqual((await api.addQuote("a", "")).ok, false);
  assert.strictEqual((await api.addQuote("a".repeat(101), "текст")).ok, false);
  assert.strictEqual((await api.addQuote("автор", "т".repeat(1001))).ok, false);
  assert.strictEqual((await api.startMovieNight({ maxPerUser: 0, mode: "wheel" })).ok, false);
  assert.strictEqual((await api.startMovieNight({ maxPerUser: 5, mode: "casino" })).ok, false);
  assert.strictEqual(calls.filter((c) => c.method === "POST").length, 0);
});

// ── Ошибки API ──────────────────────────────────────────────────────────

test("409 конфликты и 403/429/500/422/не-JSON нормализуются", async () => {
  const { api, store } = makeDibilkin({
    "GET /api/v1/me": meOk(),
    "POST /api/v1/movienight/backlog": { status: 409, body: { error: "already in backlog", title: "Интерстеллар" } },
    "POST /api/v1/movienight/wishlist": { status: 409, body: { error: "already_in_other_watchlist", error_code: "already_in_other_watchlist" } },
    "POST /api/v1/quotes": { status: 403, body: { error: "insufficient_scope" } },
    "GET /api/v1/honey/balance": { status: 429, body: { error: "rate_limited" } },
    "POST /api/v1/movienight/start": { status: 422, body: { detail: [{ loc: ["body", "mode"] }] } },
  });
  await api.connect(PANEL, TOKEN);

  assert.ok((await api.addBacklog("Интерстеллар")).error.includes("уже есть в бэклоге — «Интерстеллар»"));
  const wish = await api.addWishlist("Дюна");
  assert.ok(wish.error.includes("кто-то другой"));
  assert.strictEqual(wish.errorCode, "already_in_other_watchlist");
  assert.ok((await api.addQuote("a", "b")).error.includes("права"));
  assert.ok((await api.getBalance(true)).error.includes("60 запросов в минуту"));
  assert.ok((await api.startMovieNight({ maxPerUser: 5, mode: "wheel" })).error.includes("422"));

  // не-JSON ошибка (FastAPI отдаёт и голый текст)
  const store2 = makeStore();
  const { fetchImpl } = panelMock({
    "GET /api/v1/me": meOk(),
    "POST /api/v1/quotes": { status: 502, body: "Bad Gateway" },
  });
  const api2 = db.createDibilkin({
    settings: store2.settingsApi,
    safeStorage: store2.safeStorage,
    userDataDir: store2.dir,
    fetchImpl,
    onChange: () => {},
    logError: () => {},
  });
  await api2.connect(PANEL, TOKEN);
  const r = await api2.addQuote("a", "b");
  assert.ok(r.error.includes("502"));

  // не-JSON успех
  const store3 = makeStore();
  const { fetchImpl: f3 } = panelMock({
    "GET /api/v1/me": meOk(),
    "GET /api/v1/honey/balance": { status: 200, body: "<html>страница прокси</html>" },
  });
  const api3 = db.createDibilkin({
    settings: store3.settingsApi,
    safeStorage: store3.safeStorage,
    userDataDir: store3.dir,
    fetchImpl: f3,
    onChange: () => {},
    logError: () => {},
  });
  await api3.connect(PANEL, TOKEN);
  assert.ok((await api3.getBalance(true)).error.includes("не-JSON"));

  // токен не утекает ни в ошибки, ни в лог
  assert.ok(!store.errors.join(" ").includes(TOKEN));
});

test("сетевая ошибка fetch читается в сообщении", async () => {
  const store = makeStore();
  const { fetchImpl } = panelMock({ "GET /api/v1/me": meOk() });
  let broken = false;
  const wrapped = (url, init) => (broken ? Promise.reject(new Error("fetch failed")) : fetchImpl(url, init));
  const api = db.createDibilkin({
    settings: store.settingsApi,
    safeStorage: store.safeStorage,
    userDataDir: store.dir,
    fetchImpl: wrapped,
    onChange: () => {},
    logError: () => {},
  });
  await api.connect(PANEL, TOKEN);
  broken = true;
  const r = await api.getBalance(true);
  assert.ok(r.error.includes("не удалось связаться с панелью"));
});

test("401 от панели помечает токен отозванным; состояние видно виджету", async () => {
  const { api, store } = makeDibilkin({
    "GET /api/v1/me": meOk(),
    "GET /api/v1/honey/balance": { status: 401, body: { error: "invalid_token" } },
  });
  await api.connect(PANEL, TOKEN);
  const st0 = api.status();
  assert.strictEqual(st0.connected, true);

  const r = await api.getBalance(true);
  assert.ok(r.error.includes("токен"));
  const st = api.status();
  assert.strictEqual(st.connected, false);
  assert.strictEqual(st.revoked, true);
  assert.strictEqual(st.account.username, "Dizotero"); // последний известный
  // после отзыва действия не ходят в сеть
  const again = await api.addBacklog("Фильм");
  assert.ok(again.error.includes("отозван"));
  assert.ok(!JSON.stringify(store.changes).includes(TOKEN));
});

// ── Отключение и покой ─────────────────────────────────────────────────

test("disconnect удаляет файл токена и сбрасывает адрес панели", async () => {
  const { api, store } = makeDibilkin({ "GET /api/v1/me": meOk() });
  await api.connect(PANEL, TOKEN);
  const file = path.join(store.dir, "dibilkin-token.bin");
  assert.ok(fs.existsSync(file));
  assert.strictEqual((await api.disconnect()).ok, true);
  assert.ok(!fs.existsSync(file));
  assert.strictEqual(store.state.dibilkin.panel, "");
  const st = api.status();
  assert.strictEqual(st.connected, false);
  assert.strictEqual(st.account, null);
  // смену состояния увидели окна
  assert.ok(store.changes.some((c) => c.connected === false));
});

test("выключенный виджет не опрашивает API: без renderer-запросов сети нет", async () => {
  const { api, calls } = makeDibilkin({ "GET /api/v1/me": meOk() });
  api.init();
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(calls.length, 0); // ни одного запроса в фоне
  assert.strictEqual(api.status().connected, false);
});

// ── Регрессия настроек и каталога виджетов ───────────────────────────────

test("DEFAULTS: виджет выключен по умолчанию, ключи нормализуются, каталог совпадает", async () => {
  const Module = require("node:module");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haze-set-"));
  const load = Module._load;
  Module._load = function (request, ...rest) {
    if (request === "electron") return { app: { getPath: () => dir } };
    return load.call(this, request, ...rest);
  };
  try {
    const settings = require("../src/main/settings");
    assert.strictEqual(settings.DEFAULTS.widgets.dibilkin, false);
    assert.deepStrictEqual(settings.DEFAULTS.dibilkin, { panel: "" });
    // старый settings.json без ключей dibilkin получает их автоматом
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ notes: "старые настройки" }));
    const s = settings.load();
    assert.strictEqual(s.notes, "старые настройки");
    assert.strictEqual(s.widgets.dibilkin, false);
    assert.deepStrictEqual(s.dibilkin, { panel: "" });
    // кривое значение адреса не падает
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ dibilkin: { panel: 42 } }));
    const s2 = settings.load();
    assert.deepStrictEqual(s2.dibilkin, { panel: "" });

    // каталог виджетов согласован с настройками по умолчанию
    const { WIDGETS } = await import("../src/renderer/shared/presets.js");
    assert.ok(WIDGETS.dibilkin);
    for (const id of Object.keys(WIDGETS)) assert.ok(id in settings.DEFAULTS.widgets, `виджета ${id} нет в DEFAULTS.widgets`);
    for (const id of Object.keys(settings.DEFAULTS.widgets)) assert.ok(id in WIDGETS, `виджет ${id} не описан в каталоге`);
  } finally {
    Module._load = load;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
