// node --test: the universal plugin HTTP bridge (validateRequest + perform)
// and the registry lifecycle (register / unregister / built-in guard).
// Electron's net is injected as fetchImpl, so no Electron is needed here.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createRegistry } from "../src/renderer/widgets/registry.js";

const require_ = createRequire(import.meta.url);
const { createPluginNet, validateRequest, fetchText, REQUEST_METHODS } = require_("../src/main/pluginnet.js");

const enc = (s) => new TextEncoder().encode(s).buffer;
const res = (body, extra = {}) => ({
  ok: (extra.status || 200) >= 200 && (extra.status || 200) < 300,
  status: extra.status || 200,
  statusText: extra.statusText || "OK",
  headers: {
    forEach: (cb) => Object.entries(extra.headers || {}).forEach(([k, v]) => cb(v, k)),
    get: (k) => (extra.headers || {})[String(k).toLowerCase()] ?? null,
  },
  url: extra.url || "https://api.example.com/x",
  arrayBuffer: async () => (typeof body === "string" ? enc(body) : body),
});
const bridge = (impl) => createPluginNet({ fetchImpl: impl });

const net = bridge(async (url, init) => {
  net.last = { url, init };
  return res("ok");
});

// ── validateRequest ────────────────────────────────────────────────────────

test("validateRequest rejects malformed input", () => {
  const bad = [
    null,
    "https://api.example.com",
    { url: "" },
    { url: "not a url at all ::" },
    { url: "ftp://api.example.com/x" },
    { url: "file:///C:/Windows" },
    { url: "https://api.example.com", method: "TRACE" },
    { url: "https://api.example.com", headers: ["a", "b"] },
    { url: "https://api.example.com", headers: { "X-A": 5 } },
    { url: "https://api.example.com", body: { json: "object" } },
    { url: "https://api.example.com", timeout: "soon" },
    { url: "https://api.example.com", timeout: -1 },
  ];
  for (const input of bad) assert.throws(() => validateRequest(input), undefined, JSON.stringify(input));
});

test("validateRequest accepts http, ws stays a browser concern, huge timeout is capped", () => {
  assert.strictEqual(validateRequest({ url: "http://api.example.com" }).url, "http://api.example.com/");
  const capped = validateRequest({ url: "https://api.example.com", timeout: 99999999 });
  assert.strictEqual(capped.timeout, 600000);
  // A plugin that forgets the timeout still gets one: a hung host must never
  // leave a request pending forever inside the main process.
  assert.strictEqual(validateRequest({ url: "https://api.example.com" }).timeout, 60000);
  assert.ok(REQUEST_METHODS.has("PATCH") && !REQUEST_METHODS.has("CONNECT"));
});

test("validateRequest keeps an explicit long-polling timeout below the cap", () => {
  assert.strictEqual(validateRequest({ url: "https://api.example.com", timeout: 5 * 60 * 1000 }).timeout, 300000);
});

// ── perform: methods, headers, bodies ──────────────────────────────────────

test("GET by default, no body sent; the default timeout arms an abort signal", async () => {
  const out = await net.perform(validateRequest({ url: "https://api.example.com/x" }));
  assert.strictEqual(net.last.init.method, "GET");
  assert.strictEqual("body" in net.last.init, false);
  assert.ok("signal" in net.last.init); // the 60 s default deadline
  assert.strictEqual(out.status, 200);
  assert.strictEqual(out.ok, true);
  assert.strictEqual(new TextDecoder().decode(out.buffer), "ok");
});

test("POST with JSON body, custom headers and Bearer auth reach net intact", async () => {
  const out = await net.perform(
    validateRequest({
      url: "https://api.example.com/data",
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer SECRET-TOKEN", "X-Custom": "example" },
      body: JSON.stringify({ action: "get-data" }),
    })
  );
  assert.strictEqual(net.last.init.method, "POST");
  assert.strictEqual(net.last.init.headers["Content-Type"], "application/json");
  assert.strictEqual(net.last.init.headers["Authorization"], "Bearer SECRET-TOKEN");
  assert.strictEqual(net.last.init.headers["X-Custom"], "example");
  assert.strictEqual(net.last.init.body, '{"action":"get-data"}');
  assert.strictEqual(out.status, 200);
});

test("PUT, PATCH, DELETE and OPTIONS pass through", async () => {
  for (const method of ["PUT", "PATCH", "DELETE", "OPTIONS"]) {
    await net.perform(validateRequest({ url: "https://api.example.com/x", method, body: method === "OPTIONS" ? undefined : "x" }));
    assert.strictEqual(net.last.init.method, method);
  }
  await net.perform(validateRequest({ url: "https://api.example.com/x", method: "HEAD" }));
  assert.strictEqual("body" in net.last.init, false); // HEAD never carries a body
});

test("binary request bodies survive validation", async () => {
  const bytes = new Uint8Array([0, 1, 2, 254, 255]);
  await net.perform(validateRequest({ url: "https://api.example.com/upload", method: "POST", body: bytes }));
  assert.strictEqual(Buffer.from(net.last.init.body).toString("hex"), Buffer.from(bytes).toString("hex"));
});

test("binary responses come back byte-exact", async () => {
  const bytes = new Uint8Array([0, 128, 254, 255]);
  const b = bridge(async () => res(bytes));
  const out = await b.perform(validateRequest({ url: "https://api.example.com/bin" }));
  assert.deepStrictEqual(Array.from(out.buffer), Array.from(bytes));
});

test("response headers are collected as a plain object", async () => {
  const b = bridge(async () => res("ok", { headers: { "content-type": "application/json", "x-ratelimit-left": "99" } }));
  const out = await b.perform(validateRequest({ url: "https://api.example.com/x" }));
  assert.strictEqual(out.headers["content-type"], "application/json");
  assert.strictEqual(out.headers["x-ratelimit-left"], "99");
});

// ── HTTP errors are results, not transport failures ────────────────────────

test("401, 404 and 500 return full responses with ok=false and readable bodies", async () => {
  for (const status of [401, 404, 500]) {
    const b = bridge(async () => res(`problem-${status}`, { status }));
    const out = await b.perform(validateRequest({ url: "https://api.example.com/x" }));
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.status, status);
    assert.strictEqual(new TextDecoder().decode(out.buffer), `problem-${status}`);
  }
});

test("redirects are followed by the network stack, final url reported", async () => {
  const b = bridge(async (url, init) => {
    assert.strictEqual(init.redirect, "follow");
    return res("landed", { url: "https://api.example.com/text" });
  });
  const out = await b.perform(validateRequest({ url: "https://api.example.com/redirect" }));
  assert.strictEqual(out.status, 200);
  assert.strictEqual(new TextDecoder().decode(out.buffer), "landed");
  assert.strictEqual(out.url, "https://api.example.com/text");
});

test("timeout rejects even when net ignores abort signals", async () => {
  const b = bridge(() => new Promise(() => {})); // hangs forever, like a blackholed host
  const started = Date.now();
  await assert.rejects(b.perform(validateRequest({ url: "https://10.255.255.1/hang", timeout: 300 })), /таймаут/);
  assert.ok(Date.now() - started < 5000, "the deadline is enforced, not silently ignored");
});

test("the default timeout fires when a plugin forgot to pass one", async () => {
  const b = bridge(() => new Promise(() => {})); // blackholed host
  await assert.rejects(b.perform(validateRequest({ url: "https://10.255.255.1/hang" })), /таймаут 60000/);
});

test("timeout reads as таймаут even when net rejects with AbortError", async () => {
  const b = bridge((url, init) => new Promise((_, reject) => {
    init.signal.addEventListener("abort", () => reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" })));
  }));
  await assert.rejects(b.perform(validateRequest({ url: "https://10.255.255.1/hang", timeout: 300 })), /таймаут/);
});

test("no forced caching: two identical calls hit net twice", async () => {
  let calls = 0;
  const b = bridge(async () => (calls++, res(`n-${calls}`)));
  const first = await b.perform(validateRequest({ url: "https://api.example.com/x" }));
  const second = await b.perform(validateRequest({ url: "https://api.example.com/x" }));
  assert.strictEqual(calls, 2);
  assert.strictEqual(new TextDecoder().decode(first.buffer), "n-1");
  assert.strictEqual(new TextDecoder().decode(second.buffer), "n-2");
});

test("oversized responses are refused instead of being buffered in main", async () => {
  const huge = new Uint8Array(20 * 1024 * 1024 + 1);
  const b = bridge(async () => res(huge));
  await assert.rejects(
    b.perform(validateRequest({ url: "https://api.example.com/huge" })),
    /ответ больше 20 МБ/,
  );
});

test("the bridge caps concurrent in-flight requests", async () => {
  const gates = [];
  let calls = 0;
  // The first eight calls hang until a gate opens; later calls answer at once.
  const b = bridge(() => {
    calls++;
    return calls <= 8
      ? new Promise((resolve) => gates.push(() => resolve(res("ok"))))
      : Promise.resolve(res("ok"));
  });
  const reqs = Array.from({ length: 8 }, (_, i) => b.perform(validateRequest({ url: `https://api.example.com/slow-${i}`, timeout: 5000 })));
  // The 9th must be refused while the first eight are still in flight.
  await assert.rejects(
    b.perform(validateRequest({ url: "https://api.example.com/one-too-many" })),
    /слишком много одновременных запросов/,
  );
  gates.forEach((open) => open());
  const outs = await Promise.all(reqs);
  assert.ok(outs.every((o) => o.ok));
  // And once they settle, the bridge accepts work again.
  const after = await b.perform(validateRequest({ url: "https://api.example.com/again" }));
  assert.strictEqual(after.ok, true);
});

test("compat fetchText: plain GET text with the old result shape", async () => {
  const b = bridge(async () => res("привет"));
  const out = await fetchText((req) => b.perform(req), "https://api.example.com/x");
  assert.strictEqual(out.body, "привет");
  assert.strictEqual(out.cached, false);
  assert.ok(typeof out.at === "number");
});

// ── registry lifecycle ─────────────────────────────────────────────────────

test("registry: plugins cannot shadow built-ins, unregister works, removals are visible", () => {
  const reg = createRegistry();
  const builtin = () => ({ el: "builtin" });
  reg.register("weather", builtin);
  const pluginFactory = () => ({ el: "plugin" });

  // A plugin may not shadow a built-in widget.
  assert.strictEqual(reg.register("weather", pluginFactory, { source: "plugin" }), false);
  assert.strictEqual(reg.get("weather").factory, builtin);

  // A broken plugin is known but skipped at mount.
  reg.registerBroken("broken", null, new Error("nope"));
  assert.strictEqual(reg.get("broken").factory, null);
  assert.ok(reg.pluginIds().includes("broken"));

  // Re-registering a plugin (hot reload) is fine; unregister drops it.
  assert.strictEqual(reg.register("hello", pluginFactory, { source: "plugin", manifest: { id: "hello" } }), true);
  assert.ok(reg.pluginIds().includes("hello"));
  assert.strictEqual(reg.unregister("hello"), true);
  assert.strictEqual(reg.unregister("hello"), false, "second unregister is a no-op");
  assert.strictEqual(reg.get("hello"), null);
  assert.ok(!reg.pluginIds().includes("hello"));

  // Built-ins never leave the registry through unregister.
  assert.strictEqual(reg.unregister("weather"), false);
  assert.ok(reg.get("weather"));
});
