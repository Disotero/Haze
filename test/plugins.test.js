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
const { createPluginNet, hostAllowed } = require("../src/main/pluginnet");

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
  assert.ok(!validateManifest(manifestOf({ hosts: ["api.example.com"] })).error, "good hosts pass");
  for (const hosts of [["https://x.com"], ["*"], ["a"], [42], new Array(9).fill("api.x.com"), ["api.example.com/path"]])
    assert.ok(validateManifest(manifestOf({ hosts })).error, JSON.stringify(hosts));
});

test("range: >= and exact versions, and nothing fancier", () => {
  assert.ok(satisfies("0.2.4", ">=0.2"));
  assert.ok(!satisfies("0.1.9", ">=0.2"));
  assert.ok(satisfies("0.1.4", "<=1"));
  assert.ok(satisfies("1.0.0", "1.0.0"));
  assert.ok(!satisfies("1.0.1", "1.0.0"));
  assert.ok(!satisfies("0.1.4", ">=0.1 ~beta"));
});

// Scanner: fake userData/plugins with four folders, one per failure mode.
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

test("hostAllowed: exact and subdomains of declared hosts, nothing else", () => {
  const hosts = ["api.example.com"];
  assert.ok(hostAllowed("api.example.com", hosts));
  assert.ok(hostAllowed("v2.api.example.com", hosts));
  assert.ok(hostAllowed("API.EXAMPLE.COM", hosts));
  assert.ok(!hostAllowed("evil-api.example.com.wrong.io", hosts));
  assert.ok(!hostAllowed("notapi.example.com.wrong.io", hosts));
  assert.ok(!hostAllowed("example.com", hosts));
  assert.ok(!hostAllowed("api.example.com", []));
  assert.ok(!hostAllowed("api.example.com", undefined));
});

test("pluginnet: whitelist, cache TTL, rate limit and size cap", async () => {
  let calls = 0;
  let clock = 1000000;
  const ok = (body) => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: (async function* () {
      yield Buffer.from(body);
    })(),
  });
  const net = createPluginNet({
    logError: () => {},
    cacheDir: () => path.join(dir, "plugin-cache"),
    now: () => clock,
    fetchImpl: async () => (calls++, ok(`body-${calls}`)),
  });

  // No whitelist — no network, whatever the URL is.
  await assert.rejects(net.fetch("p", [], "https://api.example.com/x"), /нет сети/);
  await assert.rejects(net.fetch("p", ["api.example.com"], "http://api.example.com/x"), /https/);
  await assert.rejects(net.fetch("p", ["api.example.com"], "https://evil.io/x"), /не в списке/);

  // First pass hits the network, the next one inside the TTL is a cache hit.
  const a = await net.fetch("p", ["api.example.com"], "https://api.example.com/x");
  assert.strictEqual(a.cached, false);
  assert.strictEqual(a.body, "body-1");
  clock += 1000;
  const b = await net.fetch("p", ["api.example.com"], "https://api.example.com/x");
  assert.strictEqual(b.cached, true);
  assert.strictEqual(b.body, "body-1");
  assert.strictEqual(calls, 1);

  // A different URL is a real pass but rate-limited right after one.
  await assert.rejects(net.fetch("p", ["api.example.com"], "https://api.example.com/y"), /раза в минуту/);
  clock += 310000; // past the 5-minute TTL of the first URL and past the rate limit
  const c = await net.fetch("p", ["api.example.com"], "https://api.example.com/x");
  assert.strictEqual(c.cached, false);
  assert.strictEqual(c.body, "body-2");

  // Oversized bodies are cut off with an error.
  const big = createPluginNet({
    logError: () => {},
    cacheDir: () => path.join(dir, "plugin-cache"),
    now: () => clock,
    maxBytes: 4,
    fetchImpl: async () => ok("0123456789"),
  });
  await assert.rejects(big.fetch("q", ["api.example.com"], "https://api.example.com/x"), /256 КБ|больше/);
});
