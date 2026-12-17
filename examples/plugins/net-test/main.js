// Live E2E battery for the open plugin network — a worked example for
// plugin authors. Start the local server first: node server.cjs
// (127.0.0.1:4599). Renders one ✓/✗ row per check; every result also lands
// in the plugin's own settings via ctx.plugin.setCfg.
const BASE = "http://127.0.0.1:4599";

export default function netTest(ctx) {
  const el = document.createElement("div");
  el.className = "widget w-net-test";
  el.innerHTML = '<div class="glass"><div class="nt-title">NET тест</div><div class="nt-rows">проверяю…</div></div>';
  const rows = el.querySelector(".nt-rows");

  const checks = [
    "GET текст",
    "POST JSON + Bearer",
    "PUT/PATCH/DELETE",
    "HTTP 401 читается",
    "HTTP 404 читается",
    "HTTP 500 читается",
    "бинарный ответ",
    "редирект + итоговый url",
    "старый fetch() работает",
    "прямой fetch (CORS)",
    "WebSocket wss",
    "таймаут срабатывает",
  ];
  const state = checks.map(() => "…");
  const paint = () => {
    rows.innerHTML = checks.map((name, i) => `<div class="nt-row">${state[i] === "✓" ? '<span class="ok">✓</span>' : state[i] === "✗" ? '<span class="bad">✗</span>' : "…"} ${name}</div>`).join("");
    const done = state.filter((v) => v !== "…").length;
    el.dataset.done = done;
  };
  paint();

  const rText = async (url, opts) => {
    const r = await ctx.plugin.request(url, opts);
    return { r, text: await r.text() };
  };

  const run = async () => {
    // Accumulate locally: consecutive setCfg calls must not read a stale
    // settings snapshot between broadcasts and drop each other's keys.
    const cfgAcc = {};
    const set = (i, v) => {
      state[i] = v;
      paint();
      cfgAcc["c" + i] = v;
      ctx.plugin.setCfg({ ...cfgAcc }).catch(() => {});
    };
    // 1. GET text
    try {
      const { text } = await rText(`${BASE}/text`);
      set(0, text === "hello from bridge" ? "✓" : "✗ не тот текст");
    } catch (e) {
      set(0, "✗ " + (e.message || ""));
    }
    // 2. POST JSON + Bearer
    try {
      const { text } = await rText(`${BASE}/echo`, {
        method: "POST",
        headers: { Authorization: "Bearer SECRET-1", "Content-Type": "application/json", "X-Custom": "ex" },
        body: JSON.stringify({ a: 1 }),
      });
      const j = JSON.parse(text);
      set(1, j.auth === "Bearer SECRET-1" && j.custom === "ex" && j.body === '{"a":1}' ? "✓" : "✗ эхо не совпало");
    } catch (e) {
      set(1, "✗ " + (e.message || ""));
    }
    // 3. PUT/PATCH/DELETE
    try {
      const methods = [];
      for (const m of ["PUT", "PATCH", "DELETE"]) {
        const { text } = await rText(`${BASE}/echo`, { method: m, body: "x" });
        methods.push(JSON.parse(text).method);
      }
      set(2, methods.join(",") === "PUT,PATCH,DELETE" ? "✓" : "✗ " + methods.join(","));
    } catch (e) {
      set(2, "✗ " + (e.message || ""));
    }
    // 4-6. HTTP errors are readable responses, not exceptions
    for (const [slot, status] of [[3, 401], [4, 404], [5, 500]]) {
      try {
        const { r, text } = await rText(`${BASE}/status/${status}`);
        set(slot, !r.ok && r.status === status && text === `problem-${status}` ? "✓" : "✗");
      } catch (e) {
        set(slot, "✗ исключение: " + (e.message || ""));
      }
    }
    // 7. binary
    try {
      const r = await ctx.plugin.request(`${BASE}/binary`);
      const bytes = new Uint8Array(await r.arrayBuffer());
      set(6, bytes.length === 8 && bytes[4] === 0 && bytes[7] === 255 ? "✓" : "✗ байты не совпали");
    } catch (e) {
      set(6, "✗ " + (e.message || ""));
    }
    // 8. redirect + final url
    try {
      const r = await ctx.plugin.request(`${BASE}/redirect`);
      const text = await r.text();
      set(7, r.status === 200 && text === "hello from bridge" && r.url.endsWith("/text") ? "✓" : "✗ url=" + r.url);
    } catch (e) {
      set(7, "✗ " + (e.message || ""));
    }
    // 9. compat ctx.plugin.fetch
    try {
      const old = await ctx.plugin.fetch(`${BASE}/text`);
      set(8, old.body === "hello from bridge" && old.cached === false && typeof old.at === "number" ? "✓" : "✗ shape");
    } catch (e) {
      set(8, "✗ " + (e.message || ""));
    }
    // 10. direct browser fetch (CORS allowed by the test server)
    try {
      const r = await fetch(`${BASE}/json`);
      const j = await r.json();
      set(9, j.rate === 42 ? "✓" : "✗");
    } catch (e) {
      set(9, "✗ " + (e.message || ""));
    }
    // 11. WebSocket (external echo; a network failure here is not a CSP verdict)
    try {
      const verdict = await new Promise((resolve) => {
        const ws = new WebSocket("wss://ws.postman-echo.com/raw");
        const timer = setTimeout(() => resolve("✗ таймаут эха"), 6000);
        ws.onopen = () => ws.send("ping-haze");
        ws.onmessage = (e) => {
          clearTimeout(timer);
          resolve(e.data === "ping-haze" ? "✓" : "✗ эхо не совпало");
          ws.close();
        };
        ws.onerror = () => {
          clearTimeout(timer);
          resolve("✗ соединение");
        };
      });
      set(10, verdict);
    } catch (e) {
      set(10, "✗ " + (e.message || ""));
    }
    // 12. timeout aborts a hanging request
    const started = Date.now();
    try {
      await ctx.plugin.request("http://10.255.255.1:4599/hang", { timeout: 1500 });
      set(11, "✗ запрос прошёл, а должен был зависнуть");
    } catch (e) {
      const took = Date.now() - started;
      set(11, took >= 1200 && took < 6000 ? "✓" : "✗ took=" + took);
    }
    paint();
  };

  return {
    el,
    update(kind) {
      if (kind === "init") setTimeout(run, 300);
    },
  };
}