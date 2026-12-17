// node --test: manifest validation, the plugin scanner (against a fake
// userData dir), and how attachPlugins + normalize treat plugin settings.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haze-test-"));
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") return { app: { getPath: () => dir, getVersion: () => "0.1.4" } };
  return load.call(this, request, ...rest);
};
const settings = require("../src/main/settings");
const { validateManifest, satisfies } = require("../src/main/plugins-schema");
const plugins = require("../src/main/plugins");

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const manifestOf = (extra) => JSON.stringify({ id: "hello", name: "Привет", version: "1.0.0", ...extra });

test("manifest: a valid one passes and entry defaults to main.js", () => {
  const r = validateManifest(manifestOf({}));
  assert.strictEqual(r.error, undefined);
  assert.strictEqual(r.value.entry, "main.js");
});

test("manifest: bad ids, versions, entries and shapes are rejected", () => {
  for (const id of ["", "UPPER", "с-кириллицей", "a b", "x".repeat(40)]) assert.ok(validateManifest(manifestOf({ id })).error, id);
  assert.ok(validateManifest(manifestOf({ version: undefined })).error, "version is required");
  assert.ok(validateManifest(manifestOf({ version: "1.0.0c" })).error);
  assert.ok(validateManifest(manifestOf({ entry: "../etc/main.js" })).error);
  assert.ok(validateManifest(manifestOf({ entry: "https://evil/x.js" })).error);
  assert.ok(validateManifest(manifestOf({ style: "deep/nested.css" })).error);
  assert.ok(validateManifest(manifestOf({ defaults: [1] })).error);
  assert.ok(validateManifest(manifestOf({ settings: {} })).error);
  assert.ok(validateManifest('{"id":"a","name":"n","version":"1.0.0"').error, "broken JSON");
});

test("manifest: hosts is no longer validated — old manifests with any hosts still pass", () => {
  // The whitelist era ended: the field is tolerated and ignored, whatever
  // it holds, so plugins written before the open network keep installing.
  for (const hosts of [["api.example.com"], ["https://x.com"], ["*"], [], undefined]) {
    const r = validateManifest(manifestOf({ hosts }));
    assert.strictEqual(r.error, undefined, JSON.stringify(hosts));
  }
});

test("range: >= and exact versions, and nothing fancier", () => {
  assert.ok(satisfies("0.2.4", ">=0.2"));
  assert.ok(!satisfies("0.1.9", ">=0.2"));
  assert.ok(satisfies("0.1.4", "<=1"));
  assert.ok(satisfies("1.0.0", "1.0.0"));
  assert.ok(!satisfies("1.0.1", "1.0.0"));
  assert.ok(!satisfies("0.1.4", ">=0.1 ~beta"));
});

// Scanner: fake userData/plugins with folders per failure mode.
test("scanner: good, broken, duplicate and reserved ids sort out", () => {
  const root = path.join(dir, "plugins");
  const write = (name, files) => {
    fs.mkdirSync(path.join(root, name), { recursive: true });
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(root, name, f), text);
  };
  write("a-good", { "manifest.json": manifestOf({ id: "a-good" }), "main.js": "export default () => ({});" });
  write("b-bad-json", { "manifest.json": "{oops" });
  write("c-dup", { "manifest.json": manifestOf({ id: "a-good", entry: "main.js" }), "main.js": "" });
  write("d-reserved", { "manifest.json": manifestOf({ id: "weather" }), "main.js": "" });
  write("e-missing", { "manifest.json": manifestOf({ id: "e-missing", entry: "gone.js" }) });

  const list = plugins.list();
  const byDir = new Map(list.map((p) => [path.basename(p.dir), p]));
  assert.ok(!byDir.get("a-good").error, "the good plugin loads");
  assert.match(byDir.get("a-good").entryUrl, /^file:/);
  assert.ok(byDir.get("b-bad-json").error);
  assert.strictEqual(byDir.get("c-dup").error, "id уже занят другим плагином"); // duplicate loses
  assert.match(byDir.get("d-reserved").error, /занят встроенным/);
  assert.match(byDir.get("e-missing").error, /не найден/);
});

test("scanner: stamp covers the whole plugin folder, including nested helpers", () => {
  const root = path.join(dir, "plugins");
  const byDir = () => new Map(plugins.list().map((p) => [path.basename(p.dir), p]));
  const before = byDir().get("a-good").stamp;
  assert.ok(before > 0, "a good plugin gets a positive stamp");

  // Editing a nested helper module must raise the folder stamp — hot
  // reload keys off it, so an untouched stamp would serve stale modules.
  const lib = path.join(root, "a-good", "lib");
  fs.mkdirSync(lib, { recursive: true });
  fs.writeFileSync(path.join(lib, "helper.js"), "export const x = 1;");
  const after = byDir().get("a-good").stamp;
  assert.ok(after > before, "nested helper edit raises the stamp");
});

test("attachPlugins seeds DEFAULTS; merge and normalize keep plugin settings", () => {
  settings.attachPlugins([
    { id: "a-good", defaults: { days: 3 } },
    { id: "broken", error: "nope", defaults: { x: 1 } },
  ]);
  assert.strictEqual(settings.DEFAULTS.widgets["a-good"], false);
  assert.deepStrictEqual(settings.DEFAULTS.plugins["a-good"], { days: 3 });
  assert.ok(!("broken" in settings.DEFAULTS.plugins));

  const s = settings.normalize(settings.merge(settings.DEFAULTS, { widgets: { "a-good": true }, plugins: { "a-good": { days: 5 }, "a-good-nested": { deep: { x: 1 } } } }));
  assert.strictEqual(s.widgets["a-good"], true);
  assert.strictEqual(s.plugins["a-good"].days, 5);
  assert.deepStrictEqual(s.plugins["a-good-nested"], { deep: { x: 1 } }, "unknown plugin ids survive");
  assert.strictEqual(settings.normalize(settings.merge(settings.DEFAULTS, { plugins: { junk: "nope" } })).plugins.junk, undefined);
});

test("scanner: a bundled extra loses to the user copy silently", () => {
  const extra = fs.mkdtempSync(path.join(os.tmpdir(), "haze-extra-"));
  const write = (name, id) => {
    fs.mkdirSync(path.join(extra, name), { recursive: true });
    fs.writeFileSync(path.join(extra, name, "manifest.json"), manifestOf({ id }));
    fs.writeFileSync(path.join(extra, name, "main.js"), "export default () => ({});");
  };
  write("a-good", "a-good"); // same id as the user's plugin from the scanner test
  write("bundled-only", "bundled-only");
  process.env.HAZE_PLUGINS = extra;
  try {
    const list = plugins.list();
    const dup = list.filter((p) => p.id === "a-good");
    assert.ok(dup.every((p) => !p.dir.startsWith(extra)), "the bundled duplicate is not listed");
    assert.ok(dup.some((p) => !p.error), "the user copy stays healthy");
    assert.ok(list.some((p) => p.id === "bundled-only" && !p.error), "bundled-only plugins still load");
  } finally {
    delete process.env.HAZE_PLUGINS;
    fs.rmSync(extra, { recursive: true, force: true });
  }
});

test("ensureGuide copies the bundled guide once, never over user edits", () => {
  const res = fs.mkdtempSync(path.join(os.tmpdir(), "haze-res-"));
  fs.mkdirSync(path.join(res, "plugins"), { recursive: true });
  fs.writeFileSync(path.join(res, "plugins", "README.md"), "guide v1");
  const dest = path.join(dir, "plugins", "README.md");
  process.resourcesPath = res;
  try {
    plugins.ensureGuide();
    assert.strictEqual(fs.readFileSync(dest, "utf8"), "guide v1");
    fs.writeFileSync(dest, "user edits");
    plugins.ensureGuide();
    assert.strictEqual(fs.readFileSync(dest, "utf8"), "user edits");
  } finally {
    delete process.resourcesPath;
    fs.rmSync(res, { recursive: true, force: true });
    fs.rmSync(dest, { force: true });
  }
});
