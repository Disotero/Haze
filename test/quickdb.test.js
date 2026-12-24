// node --test: the quick-add bridge to local Moneta/KnigaY databases.
// Drives the real sqlite (node:sqlite) against temp files shaped like the
// apps' schemas; skipped gracefully where node:sqlite is unavailable.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

let sqlite = null;
try {
  sqlite = require("node:sqlite");
} catch {
  // older Node: the suite is skipped, the app runtime (Electron 45) has it
}

const quickdb = require("../src/main/quickdb.js");

/** Moneta db shaped like migrations.rs v7: just what the bridge touches. */
function makeMoneta(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new sqlite.DatabaseSync(file);
  db.exec(`PRAGMA user_version = 7;
  CREATE TABLE categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, type TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT 'ellipsis', color TEXT NOT NULL DEFAULT 'green',
    is_default INTEGER NOT NULL DEFAULT 0, is_hidden INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (name, type));
  CREATE TABLE accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
    icon TEXT NOT NULL DEFAULT 'wallet', color TEXT NOT NULL DEFAULT 'green',
    is_archived INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
  CREATE TABLE transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL,
    category_id INTEGER NOT NULL REFERENCES categories(id),
    amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
    transaction_date TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    account_id INTEGER NOT NULL DEFAULT 1);
  INSERT INTO categories (name, type, sort_order) VALUES ('Продукты', 'expense', 1), ('Зарплата', 'income', 1);
  INSERT INTO accounts (name, sort_order) VALUES ('Карта', 1);
  INSERT INTO accounts (name, sort_order) VALUES ('Наличные', 2);`);
  db.close();
}

/** KnigaY db shaped like migrations.rs v4: media_items + schema_migrations. */
function makeKnigay(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new sqlite.DatabaseSync(file);
  db.exec(`CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
  INSERT INTO schema_migrations (version, name, applied_at) VALUES
    (1,'initial schema','2026-01-01T00:00:00Z'),(2,'seed default preferences','2026-01-01T00:00:00Z'),
    (3,'universal event calendars','2026-01-01T00:00:00Z'),(4,'collections and item restore','2026-01-01T00:00:00Z');
  CREATE TABLE media_items (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, original_title TEXT, item_type TEXT NOT NULL,
    year INTEGER, description TEXT, cover TEXT, genres TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 2, rating INTEGER, rating_note TEXT,
    runtime INTEGER, pages INTEGER, total_chapters INTEGER, total_episodes INTEGER, seasons INTEGER,
    progress TEXT, source TEXT, external_provider TEXT, external_id TEXT, source_url TEXT,
    tags TEXT NOT NULL DEFAULT '[]', added_at TEXT NOT NULL, updated_at TEXT, completed_at TEXT,
    snoozed_until TEXT, deleted INTEGER NOT NULL DEFAULT 0);`);
  db.close();
}

test("paths: only the two known targets resolve", () => {
  assert.equal(path.normalize(quickdb.resolvePath("C:/Users/x/AppData/Roaming", "moneta")), path.normalize("C:/Users/x/AppData/Roaming/ru.moneta.app/moneta.db"));
  assert.equal(path.normalize(quickdb.resolvePath("C:/x", "knigay")), path.normalize("C:/x/com.myshelf.app/myshelf.db"));
  assert.throws(() => quickdb.resolvePath("C:/x", "steam"), /неизвестная цель/);
});

test("dates: strict YYYY-MM-DD with real month lengths", () => {
  assert.ok(quickdb.validDate("2026-02-28"));
  assert.ok(!quickdb.validDate("2026-02-30"));
  assert.ok(!quickdb.validDate("2026-13-01"));
  assert.ok(!quickdb.validDate("26-01-01"));
});

test("status: exists/schema checks for both targets", (t) => {
  if (!sqlite) return t.skip("node:sqlite недоступен в этой сборке Node");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haze-qdb-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  makeMoneta(path.join(dir, "ru.moneta.app", "moneta.db"));
  const s = quickdb.status(sqlite, dir, "moneta");
  assert.equal(s.moneta.ok, true);
  const missing = quickdb.status(sqlite, dir, "knigay");
  assert.equal(missing.knigay.exists, false);
  // forward schema → refused
  const fwd = path.join(dir, "ru.moneta.app", "moneta.db");
  const db = new sqlite.DatabaseSync(fwd);
  db.exec("PRAGMA user_version = 8;");
  db.close();
  const bad = quickdb.status(sqlite, dir, "moneta");
  assert.equal(bad.moneta.ok, false);
  assert.match(bad.moneta.error, /обновите Moneta/);
});

test("moneta: categories and accounts read back filtered and sorted", (t) => {
  if (!sqlite) return t.skip("node:sqlite недоступен в этой сборке Node");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haze-qdb-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  makeMoneta(path.join(dir, "ru.moneta.app", "moneta.db"));
  const cats = quickdb.monetaCategories(sqlite, dir);
  // ORDER BY sort_order, name — binary collation: З (U+0417) < П (U+041F)
  assert.deepEqual(cats.map((c) => c.name), ["Зарплата", "Продукты"]);
  const exp = quickdb.monetaCategories(sqlite, dir, "expense");
  assert.equal(exp.length, 1);
  assert.equal(exp[0].name, "Продукты");
  const accs = quickdb.monetaAccounts(sqlite, dir);
  assert.deepEqual(accs.map((a) => a.name), ["Карта", "Наличные"]);
});

test("moneta: quick add writes minor units, default account and today", (t) => {
  if (!sqlite) return t.skip("node:sqlite недоступен в этой сборке Node");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haze-qdb-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "ru.moneta.app", "moneta.db");
  makeMoneta(file);
  const { id } = quickdb.monetaAdd(sqlite, dir, { type: "expense", amount: "149,90", categoryId: 1 });
  const db = new sqlite.DatabaseSync(file, { readOnly: true });
  const row = db.prepare("SELECT type, amount_minor, transaction_date, note, account_id FROM transactions WHERE id = ?").get(id);
  db.close();
  assert.equal(row.type, "expense");
  assert.equal(row.amount_minor, 14990); // "149,90" руб → 14990 копеек
  assert.equal(row.transaction_date, quickdb.localToday());
  assert.equal(row.account_id, 1); // первый активный счёт
  // income into an expense category is refused
  assert.throws(() => quickdb.monetaAdd(sqlite, dir, { type: "income", amount: 10, categoryId: 1 }), /не подходит к типу/);
  assert.throws(() => quickdb.monetaAdd(sqlite, dir, { type: "expense", amount: 0, categoryId: 1 }), /больше нуля/);
  assert.throws(() => quickdb.monetaAdd(sqlite, dir, { type: "expense", amount: 2_000_000, categoryId: 1 }), /1 000 000/);
  assert.throws(() => quickdb.monetaAdd(sqlite, dir, { type: "expense", amount: 5, categoryId: 99 }), /категория не найдена/);
  assert.throws(() => quickdb.monetaAdd(sqlite, dir, { type: "expense", amount: 5, categoryId: 1, date: "2026-02-30" }), /ГГГГ-ММ-ДД/);
});

test("knigay: quick add writes want-status item with cover and ids", (t) => {
  if (!sqlite) return t.skip("node:sqlite недоступен в этой сборке Node");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haze-qdb-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "com.myshelf.app", "myshelf.db");
  makeKnigay(file);
  const { id } = quickdb.knigayAdd(sqlite, dir, {
    itemType: "movie",
    title: "Прибытие",
    year: 2016,
    coverUrl: "https://image.tmdb.org/t/p/w500/x2FJsf1ElAgr63Y3PNPBJGy7zYb.jpg",
    externalProvider: "cinemeta",
    externalId: "tt2548422",
  });
  assert.match(id, /^item_[0-9a-f]{16}$/);
  const db = new sqlite.DatabaseSync(file, { readOnly: true });
  const row = db.prepare("SELECT title, item_type, year, status, cover, external_provider, external_id, genres, added_at FROM media_items WHERE id = ?").get(id);
  db.close();
  assert.equal(row.title, "Прибытие");
  assert.equal(row.item_type, "movie");
  assert.equal(row.year, 2016);
  assert.equal(row.status, "want");
  assert.match(row.cover, /^https:/);
  assert.equal(row.external_provider, "cinemeta");
  assert.equal(row.genres, "[]");
  assert.match(row.added_at, /^\d{4}-\d{2}-\d{2}T/);
  // duplicate title+type refused; junk types, providers and cover urls too
  assert.throws(() => quickdb.knigayAdd(sqlite, dir, { itemType: "movie", title: "Прибытие" }), /уже есть/);
  assert.throws(() => quickdb.knigayAdd(sqlite, dir, { itemType: "serial", title: "x" }), /неизвестный тип/);
  assert.throws(() => quickdb.knigayAdd(sqlite, dir, { itemType: "movie", title: "x", coverUrl: "file://c:/x.png" }), /http\(s\)/);
  assert.throws(() => quickdb.knigayAdd(sqlite, dir, { itemType: "movie", title: "x", externalProvider: "kinopoisk" }), /неизвестный провайдер/);
  assert.throws(() => quickdb.knigayAdd(sqlite, dir, { itemType: "movie", title: "" }), /пустое название/);
});
