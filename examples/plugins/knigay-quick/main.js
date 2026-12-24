// KnigaY: быстрое добавление — печатаете название, выбираете вариант из
// каталога, карточка уходит в библиотеку KnigaY (статус «Хочу»). Поиск —
// через сетевой мост Haze по публичным каталогам (Cinemeta для фильмов и
// сериалов, Jikan для аниме и манги, OpenLibrary для книг), запись — через
// брокер (гранты «Сеть» и «Локальные базы»). Обложка берётся из ответа
// каталога: KnigaY умеет показывать http(s)-обложки напрямую.

const TYPES = [
  { key: "movie", label: "Фильм" },
  { key: "series", label: "Сериал" },
  { key: "anime", label: "Аниме" },
  { key: "manga", label: "Манга" },
  { key: "book", label: "Книга" },
];

export default function knigayQuick(ctx) {
  const root = document.createElement("div");
  root.className = "widget w-knigay-quick";
  root.setAttribute("data-focus", "");
  root.innerHTML = `
    <div class="glass">
      <div class="kq-head"><span class="kq-title">KnigaY</span></div>
      <div class="kq-types"></div>
      <input class="kq-query" placeholder="название…" autocomplete="off" spellcheck="false" />
      <div class="kq-results"></div>
      <div class="kq-status"></div>
    </div>`;

  const $ = (sel) => root.querySelector(sel);
  const typesEl = $(".kq-types");
  const queryEl = $(".kq-query");
  const resultsEl = $(".kq-results");
  const statusEl = $(".kq-status");

  let type = TYPES.some((t) => t.key === ctx.plugin.cfg.defaultType) ? ctx.plugin.cfg.defaultType : "movie";
  let lastList = []; // последний удачный ответ: DOM не хранит объекты
  let seq = 0; // защита от устаревших ответов: применяется только последний
  let timer = null;
  let busy = false;

  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // Причина сетевого сбоя — коротко и честно (таймаут, TLS, статус),
  // чтобы было видно ЧТО не работает, а не безликое «сеть недоступна».
  const shortErr = (m) =>
    String(m || "")
      .replace(/^plugin:broker: /, "")
      .replace(/^plugin:request: /, "")
      .replace(/^quickadd:knigay: /, "")
      .slice(0, 64);
  const netErr = (e) => (/разрешени/i.test(e.message) ? e.message : `Сеть: ${shortErr(e.message) || "не отвечает"}`);

  function status(text, cls = "") {
    statusEl.textContent = text || "";
    statusEl.className = `kq-status ${cls}`;
  }

  function paintTypes() {
    typesEl.innerHTML = TYPES.map(
      (t) => `<button class="kq-type ${t.key === type ? "on" : ""}" data-type="${t.key}" type="button">${esc(t.label)}</button>`,
    ).join("");
  }

  function paintResults(list) {
    lastList = list;
    if (!list.length) {
      resultsEl.innerHTML = `<div class="kq-hint">Ничего не нашлось</div>`;
      return;
    }
    resultsEl.innerHTML = list
      .map(
        (r) => `<button class="kq-item" data-id="${esc(r.externalId || r.title)}" type="button">
          ${r.cover ? `<img class="kq-poster" src="${esc(r.cover)}" alt="" loading="lazy" />` : `<span class="kq-poster kq-nocover">▢</span>`}
          <span class="kq-meta"><b>${esc(r.title)}</b><small>${esc(r.meta)}</small></span>
        </button>`,
      )
      .join("");
  }

  function paintSearching() {
    paintResults([]);
    resultsEl.innerHTML = `<div class="kq-hint">Ищу…</div>`;
  }

  // Каталоги публичные, ключей не требуется. Таймауты — щедрые, но конечные.
  async function searchCinemeta(kind, q) {
    const res = await ctx.plugin.request(`https://v3-cinemeta.strem.io/search/${encodeURIComponent(kind)}/${encodeURIComponent(q)}.json`, { timeout: 15000 });
    if (!res.ok) throw new Error(`catalog ${res.status}`);
    const data = await res.json();
    return (data.metas || []).slice(0, 6).map((m) => ({
      title: m.name,
      meta: String(m.releaseInfo || "").slice(0, 32),
      year: parseInt(String(m.releaseInfo || ""), 10) || null,
      cover: typeof m.poster === "string" && m.poster.startsWith("http") ? m.poster : "",
      provider: "cinemeta",
      externalId: String(m.id || "").replace(/^(cinemeta|meta):/, ""),
      sourceUrl: "",
    }));
  }

  async function searchJikan(kind, q) {
    const res = await ctx.plugin.request(`https://api.jikan.moe/v4/${encodeURIComponent(kind)}?q=${encodeURIComponent(q)}&limit=6`, { timeout: 15000 });
    if (!res.ok) throw new Error(`catalog ${res.status}`);
    const data = await res.json();
    return (data.data || []).slice(0, 6).map((m) => ({
      title: m.title,
      meta: [m.year, m.type].filter(Boolean).join(" · "),
      year: m.year || null,
      cover: m.images?.jpg?.image_url || "",
      provider: "jikan",
      externalId: String(m.mal_id || ""),
      sourceUrl: m.url || "",
    }));
  }

  async function searchBooks(q) {
    const res = await ctx.plugin.request(`https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=6`, { timeout: 15000 });
    if (!res.ok) throw new Error(`catalog ${res.status}`);
    const data = await res.json();
    return (data.docs || []).slice(0, 6).map((d) => ({
      title: d.title,
      meta: [d.first_publish_year, (d.author_name || [])[0]].filter(Boolean).join(" · ").slice(0, 48),
      year: d.first_publish_year || null,
      cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : "",
      provider: "openlibrary",
      externalId: d.key ? String(d.key).replace("/works/", "") : "",
      sourceUrl: d.key ? `https://openlibrary.org${d.key}` : "",
    }));
  }

  // Свежий поиск: с дебаунсом на печатание и отсечением устаревших ответов.
  function search(q) {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const my = ++seq;
      paintSearching();
      try {
        const list = type === "book" ? await searchBooks(q) : type === "anime" || type === "manga" ? await searchJikan(type, q) : await searchCinemeta(type, q);
        if (my !== seq) return;
        paintResults(list);
      } catch (e) {
        if (my !== seq) return;
        resultsEl.innerHTML = "";
        status(netErr(e), "err");
      }
    }, 450);
  }

  async function add(item) {
    if (busy) return;
    busy = true;
    status("");
    try {
      await ctx.plugin.action("quickadd:knigay", {
        itemType: type,
        title: item.title,
        year: item.year,
        coverUrl: item.cover,
        sourceUrl: item.sourceUrl,
        externalProvider: item.provider,
        externalId: item.externalId,
      });
      resultsEl.innerHTML = "";
      queryEl.value = "";
      status(`«${item.title}» — в библиотеке ✓`, "ok");
    } catch (e) {
      status(shortErr(e.message), "err");
    } finally {
      busy = false;
    }
  }

  typesEl.addEventListener("click", (e) => {
    const b = e.target.closest(".kq-type");
    if (!b || b.dataset.type === type) return;
    type = b.dataset.type;
    paintTypes();
    resultsEl.innerHTML = "";
    status("");
    ctx.plugin.setCfg({ defaultType: type });
    const q = queryEl.value.trim();
    if (q.length >= 2) search(q);
  });

  queryEl.addEventListener("input", () => {
    const q = queryEl.value.trim();
    if (q.length < 2) {
      seq++; // гасим летящий запрос: ввод стёрли
      clearTimeout(timer);
      resultsEl.innerHTML = "";
      status("");
      return;
    }
    search(q);
  });
  queryEl.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    clearTimeout(timer);
    const q = queryEl.value.trim();
    if (q.length >= 2) search(q);
  });

  resultsEl.addEventListener("click", (e) => {
    const b = e.target.closest(".kq-item");
    if (!b) return;
    const item = lastList.find((r) => (r.externalId || r.title) === b.dataset.id);
    if (item) void add(item);
  });

  return {
    el: root,
    update(kind) {
      if (kind === "init") paintTypes();
    },
    // Таймер дебаунса — единственный внешний ресурс: гасим при удалении.
    destroy() {
      clearTimeout(timer);
      seq++;
    },
  };
}
