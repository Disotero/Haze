// Quick-add bridge to the user's local Moneta and KnigaY databases.
//
// Haze, Moneta and KnigaY are three local apps of the same user; these two
// widget plugins let them record a Moneta transaction or add a KnigaY library
// item without switching windows. The bridge is a structured API, NOT raw SQL
// from the plugin: a plugin names an operation with validated arguments, this
// module builds the statements itself.
//
// Safety rails:
//   • the DB file is resolved only from the two known targets, never a path
//     from the plugin;
//   • the schema fingerprint is checked on every open (Moneta PRAGMA
//     user_version = 7; KnigaY max(schema_migrations.version) = 4) — a
//     mismatch means the app migrated forward and we refuse to touch it;
//   • every open sets busy_timeout and closes right after the statement, so
//     the owning app keeps its locks;
//   • amounts arrive in rubles, leave as integer minor units (кopecks) and
//     must be positive; dates are strict YYYY-MM-DD; free text is capped.
//
// The sqlite factory is injectable so `node --test` (plain Node, no Electron)
// can drive everything against temp files.

const path = require("node:path");

const TARGETS = {
  moneta: { file: path.join("ru.moneta.app", "moneta.db"), label: "Moneta" },
  knigay: { file: path.join("com.myshelf.app", "myshelf.db"), label: "KnigaY" },
};

const MONETA_SCHEMA_VERSION = 7; // PRAGMA user_version (migrations.rs SCHEMA_VERSION)
const KNIGAY_SCHEMA_VERSION = 4; // max(schema_migrations.version) (migrations.rs)

const MONETA_TYPES = new Set(["income", "expense"]);
const KNIGAY_TYPES = new Set(["movie", "series", "anime", "manga", "book", "video", "game"]);
const KNIGAY_PROVIDERS = new Set(["tmdb", "cinemeta", "jikan", "openlibrary", "steam"]);

const MAX_AMOUNT_MINOR = 100_000_000_00; // 100 000 000 ₽ — a typo guard, not a policy
const MAX_TEXT = 300;
const MAX_AMOUNT_RUBLES = 1_000_000; // one million per quick entry

/** Resolve the DB file for a target under the user's appData dir. */
function resolvePath(base, target) {
  const t = TARGETS[target];
  if (!t) throw new Error(`quickdb: неизвестная цель «${String(target)}» (доступны: ${Object.keys(TARGETS).join(", ")})`);
  return path.join(String(base), t.file);
}

/** Local date YYYY-MM-DD — Moneta stores local dates on purpose (fix cca7280). */
function localToday() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** ISO date only; anything else is rejected before it reaches the DB. */
function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1) return false;
  const maxDay = new Date(y, m, 0).getDate();
  return d <= maxDay;
}

const cleanText = (v, max = MAX_TEXT) => {
  const s = String(v ?? "").trim();
  return s ? s.slice(0, max) : "";
};

/** Open a short-lived connection with a busy timeout; caller must close(). */
function openDb(sqlite, file, { readOnly = false } = {}) {
  const db = new sqlite.DatabaseSync(file, { readOnly, allowExtension: false });
  try {
    db.exec("PRAGMA busy_timeout = 2000;");
  } catch {
    // a fake in-memory impl in tests may not support pragmas
  }
  return db;
}

/** Schema fingerprint: refuses forward-migrated or foreign databases. */
function checkSchema(sqlite, file, target) {
  const db = openDb(sqlite, file, { readOnly: true });
  try {
    if (target === "moneta") {
      const row = db.prepare("PRAGMA user_version;").get();
      const version = Number(row?.user_version ?? 0);
      if (version !== MONETA_SCHEMA_VERSION) {
        throw new Error(`quickdb: схема Moneta не поддерживается (v${version}, ожидается v${MONETA_SCHEMA_VERSION}) — обновите Moneta`);
      }
    } else {
      const row = db.prepare("SELECT MAX(version) AS v FROM schema_migrations;").get();
      const version = Number(row?.v ?? 0);
      if (version !== KNIGAY_SCHEMA_VERSION) {
        throw new Error(`quickdb: схема KnigaY не поддерживается (v${version}, ожидается v${KNIGAY_SCHEMA_VERSION}) — обновите KnigaY`);
      }
    }
  } finally {
    db.close();
  }
}

/** Availability of one or both targets: { moneta: { exists, ok, error? }, ... } */
function status(sqlite, base, target = "moneta") {
  const names = target && target !== "all" ? [target] : Object.keys(TARGETS);
  const out = {};
  for (const name of names) {
    const file = resolvePath(base, name);
    if (!require("node:fs").existsSync(file)) {
      out[name] = { exists: false, ok: false, error: `база ${TARGETS[name].label} не найдена` };
      continue;
    }
    try {
      checkSchema(sqlite, file, name);
      out[name] = { exists: true, ok: true };
    } catch (e) {
      out[name] = { exists: true, ok: false, error: e.message };
    }
  }
  return out;
}

/** Moneta categories: id, name, type, icon, color. Optionally by type. */
function monetaCategories(sqlite, base, type) {
  if (type != null && !MONETA_TYPES.has(type)) throw new Error(`quickadd: тип должен быть income или expense`);
  const file = resolvePath(base, "moneta");
  checkSchema(sqlite, file, "moneta");
  const db = openDb(sqlite, file, { readOnly: true });
  try {
    const sql = `SELECT id, name, type, icon, color FROM categories
                 WHERE is_hidden = 0 ${type ? "AND type = ?" : ""}
                 ORDER BY sort_order, name`;
    const stmt = db.prepare(sql);
    return stmt.all(...(type ? [type] : []));
  } finally {
    db.close();
  }
}

/** Moneta accounts: active ones, default pick order. */
function monetaAccounts(sqlite, base) {
  const file = resolvePath(base, "moneta");
  checkSchema(sqlite, file, "moneta");
  const db = openDb(sqlite, file, { readOnly: true });
  try {
    return db
      .prepare("SELECT id, name FROM accounts WHERE is_archived = 0 ORDER BY sort_order, id")
      .all();
  } finally {
    db.close();
  }
}

/**
 * Insert a Moneta transaction. Input (validated, from the plugin):
 *   type: "income" | "expense"; amount: rubles > 0 (≤ 1 млн);
 *   categoryId: number; accountId: optional (else first active account);
 *   date: optional "YYYY-MM-DD" (else today, local); note: optional ≤ 300.
 * Returns { id }.
 */
function monetaAdd(sqlite, base, input) {
  if (!input || typeof input !== "object") throw new Error("quickadd:moneta: ожидается объект с параметрами");
  const type = input.type;
  if (!MONETA_TYPES.has(type)) throw new Error("quickadd:moneta: тип должен быть income или expense");

  // Запятая и пробелы — как их печатает человек: «1 499,90» → 1499.9.
  const amount = Number(String(input.amount ?? "").replace(/\s/g, "").replace(",", "."));
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("quickadd:moneta: сумма должна быть числом больше нуля");
  if (amount > MAX_AMOUNT_RUBLES) throw new Error("quickadd:moneta: сумма больше 1 000 000 ₽");
  const minor = Math.round(amount * 100);
  if (minor <= 0 || minor > MAX_AMOUNT_MINOR) throw new Error("quickadd:moneta: некорректная сумма");

  const categoryId = Number(input.categoryId);
  if (!Number.isInteger(categoryId) || categoryId <= 0) throw new Error("quickadd:moneta: выберите категорию");
  const date = input.date == null || input.date === "" ? localToday() : String(input.date);
  if (!validDate(date)) throw new Error("quickadd:moneta: дата — строка ГГГГ-ММ-ДД");
  const note = cleanText(input.note);

  const file = resolvePath(base, "moneta");
  checkSchema(sqlite, file, "moneta");
  const db = openDb(sqlite, file);
  try {
    db.exec("BEGIN;");
    try {
      const cat = db.prepare("SELECT id, type FROM categories WHERE id = ?").get(categoryId);
      if (!cat) throw new Error("quickadd:moneta: категория не найдена");
      if (cat.type !== type) throw new Error("quickadd:moneta: категория не подходит к типу операции");

      let accountId;
      if (input.accountId != null && input.accountId !== "") {
        accountId = Number(input.accountId);
        if (!Number.isInteger(accountId) || accountId <= 0) throw new Error("quickadd:moneta: некорректный счёт");
        const acc = db.prepare("SELECT id FROM accounts WHERE id = ?").get(accountId);
        if (!acc) throw new Error("quickadd:moneta: счёт не найден");
      } else {
        const acc = db.prepare("SELECT id FROM accounts WHERE is_archived = 0 ORDER BY sort_order, id LIMIT 1").get();
        if (!acc) throw new Error("quickadd:moneta: в Moneta нет активного счёта");
        accountId = acc.id;
      }

      const res = db
        .prepare(
          `INSERT INTO transactions (type, category_id, amount_minor, transaction_date, note, account_id)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(type, categoryId, minor, date, note, accountId);
      db.exec("COMMIT;");
      return { id: Number(res.lastInsertRowid) };
    } catch (e) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // nothing to roll back
      }
      throw e;
    }
  } finally {
    db.close();
  }
}

/**
 * Insert a KnigaY library item (status "want", пустые жанры/теги — приложение
 * само чинит обложки и вкусы при первом открытии). Input:
 *   itemType: movie|series|anime|manga|book|video|game; title: 1..300;
 *   year: optional; coverUrl / sourceUrl: optional http(s); externalProvider:
 *   optional (tmdb|cinemeta|jikan|openlibrary|steam) + externalId.
 * Returns { id }.
 */
function knigayAdd(sqlite, base, input) {
  if (!input || typeof input !== "object") throw new Error("quickadd:knigay: ожидается объект с параметрами");
  const itemType = input.itemType;
  if (!KNIGAY_TYPES.has(itemType)) throw new Error(`quickadd:knigay: неизвестный тип «${String(itemType)}»`);
  const title = cleanText(input.title);
  if (!title) throw new Error("quickadd:knigay: пустое название");

  let year = null;
  if (input.year != null && input.year !== "") {
    year = Number(input.year);
    if (!Number.isInteger(year) || year < 1000 || year > 3000) throw new Error("quickadd:knigay: некорректный год");
  }
  const cover = input.coverUrl == null ? "" : String(input.coverUrl).trim();
  if (cover && !/^https?:\/\//i.test(cover)) throw new Error("quickadd:knigay: обложка — только http(s) ссылка");
  const sourceUrl = input.sourceUrl == null ? "" : String(input.sourceUrl).trim();
  if (sourceUrl && !/^https?:\/\//i.test(sourceUrl)) throw new Error("quickadd:knigay: источник — только http(s) ссылка");
  let provider = input.externalProvider == null || input.externalProvider === "" ? null : String(input.externalProvider);
  if (provider != null && !KNIGAY_PROVIDERS.has(provider)) throw new Error(`quickadd:knigay: неизвестный провайдер «${provider}»`);
  const externalId = provider ? cleanText(input.externalId, 120) : "";
  if (provider && !externalId) provider = null;

  // Same shape as KnigaY's new_id(): item_ + 16 hex of nanos ^ seq ^ pid.
  const nanos = BigInt(Date.now()) * 1_000_000n;
  knigayAdd._seq = ((knigayAdd._seq ?? 0) + 1) & 0xffff;
  const seq = knigayAdd._seq;
  const pid = process.pid >>> 0;
  const id = `item_${((nanos ^ (BigInt(seq) << 32n) ^ (BigInt(pid) << 48n)) & 0xffffffffffffffffn).toString(16).padStart(16, "0")}`;
  const addedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

  const file = resolvePath(base, "knigay");
  checkSchema(sqlite, file, "knigay");
  const db = openDb(sqlite, file);
  try {
    const dup = db
      .prepare("SELECT id FROM media_items WHERE title = ? AND item_type = ? AND deleted = 0 LIMIT 1")
      .get(title, itemType);
    if (dup) throw new Error(`quickadd:knigay: «${title}» уже есть в библиотеке`);

    db.prepare(
      `INSERT INTO media_items (id, title, item_type, year, cover, genres, status, external_provider, external_id, source_url, tags, added_at)
       VALUES (?, ?, ?, ?, ?, '[]', 'want', ?, ?, ?, '[]', ?)`,
    ).run(id, title, itemType, year, cover || null, provider, externalId || null, sourceUrl || null, addedAt);
    return { id };
  } finally {
    db.close();
  }
}

/** Wire-up with the real Node SQLite; `base` is the user's appData dir. */
function createQuickDb({ base, sqlite } = {}) {
  const impl = sqlite ?? require("node:sqlite");
  return {
    status: (target) => status(impl, base, target),
    monetaCategories: (type) => monetaCategories(impl, base, type),
    monetaAccounts: () => monetaAccounts(impl, base),
    monetaAdd: (input) => monetaAdd(impl, base, input),
    knigayAdd: (input) => knigayAdd(impl, base, input),
  };
}

module.exports = {
  TARGETS,
  MONETA_SCHEMA_VERSION,
  KNIGAY_SCHEMA_VERSION,
  resolvePath,
  localToday,
  validDate,
  status,
  monetaCategories,
  monetaAccounts,
  monetaAdd,
  knigayAdd,
  createQuickDb,
};
