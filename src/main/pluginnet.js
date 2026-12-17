// Universal HTTP bridge for widget plugins. Plugins are user-installed code
// and the user owns what they talk to (see docs/PLUGINS.md), so there are no
// host lists, rate limits or server-side caches here — a plugin talks to any
// API it wants, with its own headers, methods and bodies.
//
// The renderer's CSP allows direct fetch/WebSocket, but CORS still applies to
// browser-side requests, so this bridge exists for APIs without CORS: main
// performs the request with Electron's net and returns a fully serialized
// response (status, headers, final URL, bytes). The renderer rebuilds a real
// `Response` from it, so plugins get the usual .json()/.text()/.arrayBuffer().
//
// HTTP errors (401/404/500…) are normal results, not transport errors: the
// full response comes back with ok=false. Only transport-level failures
// (DNS, timeout, aborted) reject the promise.
//
// Requests are never cached and never logged (URLs may carry tokens).
// Only the widgets window may call this IPC — the handler in main.js checks
// the sender.

const REQUEST_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const MAX_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes, for long-polling APIs

/**
 * Validate and normalize a request coming over IPC. Throws with a readable
 * message on anything malformed — a bad argument must not reach net.
 */
function validateRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("plugin:request: ожидается объект { url, method?, headers?, body?, timeout? }");
  }
  if (typeof input.url !== "string" || !input.url.trim()) throw new Error("plugin:request: пустой адрес");
  let url;
  try {
    url = new URL(input.url.trim());
  } catch {
    throw new Error("plugin:request: адрес не читается");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("plugin:request: поддерживаются только http и https (ws — напрямую из плагина)");
  }
  const method = typeof input.method === "string" && input.method.trim() ? input.method.trim().toUpperCase() : "GET";
  if (!REQUEST_METHODS.has(method)) throw new Error(`plugin:request: неизвестный метод «${method}»`);

  const headers = {};
  if (input.headers != null) {
    if (typeof input.headers !== "object" || Array.isArray(input.headers)) {
      throw new Error("plugin:request: headers должен быть объектом { «Имя»: «значение» }");
    }
    for (const [name, value] of Object.entries(input.headers)) {
      if (typeof name !== "string" || !name.trim() || typeof value !== "string") {
        throw new Error("plugin:request: каждый заголовок — пара строк { имя: значение }");
      }
      headers[name.trim()] = value;
      if (Object.keys(headers).length > 64) throw new Error("plugin:request: слишком много заголовков (максимум 64)");
    }
  }

  let body;
  if (input.body != null) {
    const isBytes = input.body instanceof Uint8Array || input.body instanceof ArrayBuffer;
    if (typeof input.body !== "string" && !isBytes) {
      throw new Error("plugin:request: body должен быть строкой или бинарными данными (для JSON передавай JSON.stringify)");
    }
    body = input.body;
  }

  let timeout = null;
  if (input.timeout != null) {
    timeout = Number(input.timeout);
    if (!Number.isFinite(timeout) || timeout <= 0) throw new Error("plugin:request: timeout — положительное число миллисекунд");
    if (timeout > MAX_TIMEOUT_MS) timeout = MAX_TIMEOUT_MS;
  }

  return { url: url.href, method, headers, body, timeout };
}

/**
 * Perform the request. `deps.fetchImpl` is injectable for `node --test`;
 * in Electron this is net.fetch over an isolated in-memory session (no
 * cookies from Haze's own browser are ever sent). Redirects are followed
 * by the network stack ("manual" mode is broken in Electron's net — it
 * answers "Redirect was cancelled").
 *
 * The timeout is a hard Promise.race deadline in addition to the abort
 * signal: field testing showed net.fetch can outlive its own signal, and
 * the caller must always get control back.
 */
function createPluginNet({ fetchImpl } = {}) {
  async function perform(req) {
    const init = { method: req.method, headers: req.headers, redirect: "follow" };
    if (req.body !== undefined && req.method !== "GET" && req.method !== "HEAD") init.body = req.body;
    let abortTimer = null;
    if (req.timeout) {
      const controller = new AbortController();
      init.signal = controller.signal;
      abortTimer = setTimeout(() => controller.abort(), req.timeout);
    }
    const doFetch = fetchImpl || ((href, i) => require("electron").net.fetch(href, { useSessionCookies: false, ...i }));
    try {
      const res = await Promise.race([
        doFetch(req.url, init),
        ...(req.timeout
          ? [new Promise((_, reject) => setTimeout(() => reject(new Error(`plugin:request: таймаут ${req.timeout} мс`)), req.timeout))]
          : []),
      ]);
      const headers = {};
      if (res.headers && typeof res.headers.forEach === "function") res.headers.forEach((v, k) => (headers[k] = v));
      const buffer = new Uint8Array(await res.arrayBuffer());
      return {
        ok: Boolean(res.ok),
        status: res.status || 0,
        statusText: res.statusText || "",
        url: res.url || req.url,
        headers,
        buffer,
      };
    } finally {
      if (abortTimer) clearTimeout(abortTimer);
    }
  }
  return { perform };
}

/** Compatibility path for the old ctx.plugin.fetch(url): plain GET text. */
async function fetchText(perform, url) {
  const res = await perform(validateRequest({ url }));
  return { body: new TextDecoder("utf-8").decode(res.buffer), cached: false, at: Date.now() };
}

module.exports = { validateRequest, createPluginNet, fetchText, REQUEST_METHODS };
