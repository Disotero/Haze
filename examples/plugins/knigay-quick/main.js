// KnigaY: быстрое добавление — печатаете название, выбираете вариант из
// каталога, карточка уходит в библиотеку KnigaY (статус «Хочу»). Поиск —
// через сетевой мост Haze по публичным каталогам с запасными провайдерами:
// фильмы/сериалы/игры — IMDb suggestion (запасной Cinemeta), аниме/манга —
// AniList GraphQL (запасной Jikan), книги — OpenLibrary. Обложки берутся
// из ответа каталога: их хосты доступны даже там, где API-хосты блокируются.
// Запись — через брокер (гранты «Сеть» и «Локальные базы»).

const TYPES = [
  { key: "movie", label: "Фильм", icon: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 5v5M17 5v5"/>' },
  { key: "series", label: "Сериал", icon: '<rect x="3" y="8" width="18" height="13" rx="2"/><path d="m17 2-5 6-5-6"/>' },
  { key: "anime", label: "Аниме", icon: '<circle cx="12" cy="8" r="3.6"/><path d="M5 21c.6-4 3.1-6 7-6s6.4 2 7 6"/>' },
  { key: "manga", label: "Манга", icon: '<path d="M2 5h6a4 4 0 0 1 4 4v11a3 3 0 0 0-3-3H2z"/><path d="M22 5h-6a4 4 0 0 0-4 4v11a3 3 0 0 1 3-3h7z"/>' },
  { key: "book", label: "Книга", icon: '<path d="M5 3h11a3 3 0 0 1 3 3v15H8a3 3 0 0 0-3 3V3z"/><path d="M8 17h11"/>' },
  { key: "game", label: "Игра", icon: '<path d="M7 12h4M9 10v4M15 11h.01M18 9h.01"/><path d="M17.3 5H6.7a4 4 0 0 0-4 4.6c.3 2.1.8 5.2 1 6.4a2.6 2.6 0 0 0 4.5 1.2L9.6 15h4.8l1.4 2.2a2.6 2.6 0 0 0 4.5-1.2c.2-1.2.7-4.3 1-6.4A4 4 0 0 0 17.3 5z"/>' },
];
const SEARCH_ICON = '<circle cx="11" cy="11" r="6.5"/><path d="m16.2 16.2 4.3 4.3"/>';
const BOOK_ICON = '<path d="M5 3h11a3 3 0 0 1 3 3v15H8a3 3 0 0 0-3 3V3z"/><path d="M8 17h11"/>';
const CHEV_ICON = '<path d="m9 5 7 7-7 7"/>';
const svgWrap = (inner, cls = "") => `<svg class="kq-svg ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${inner}</svg>`;

export default function knigayQuick(ctx) {
  const root = document.createElement("div");
  root.className = "widget w-knigay-quick";
  root.setAttribute("data-focus", "");
  root.innerHTML = `
    <div class="glass">
      <div class="kq-head"><span class="kq-appicon">${svgWrap(BOOK_ICON)}</span><b class="kq-title">KnigaY</b><span class="kq-chev">${svgWrap(CHEV_ICON)}</span></div>
      <div class="kq-types"></div>
      <div class="kq-search"><span class="kq-searchicon">${svgWrap(SEARCH_ICON)}</span><input class="kq-query" placeholder="название…" autocomplete="off" spellcheck="false" /></div>
      <div class="kq-status"></div>
    </div>
    <div class="kq-pop" hidden>
      <div class="glass kq-pop-glass"><div class="kq-results"></div></div>
    </div>`;

  const $ = (sel) => root.querySelector(sel);
  const typesEl = $(".kq-types");
  const queryEl = $(".kq-query");
  const resultsEl = $(".kq-results");
  const statusEl = $(".kq-status");
  const popEl = $(".kq-pop");

  // Результаты — всплывающая панель поверх соседей: обёртка не .glass, поэтому
  // в раскладку (insetOf) не входит — карточка компактная, соседи не двигаются.
  function placePop() {
    const r = root.getBoundingClientRect();
    const up = r.bottom + 6 + popEl.offsetHeight > innerHeight - 8;
    root.classList.toggle("kq-up", up);
  }
  function openPop() {
    cancelHide();
    popEl.hidden = false;
    root.classList.add("kq-pop-open");
    placePop();
  }
  function closePop() {
    popEl.hidden = true;
    root.classList.remove("kq-up", "kq-pop-open");
  }

  // Курсор ушёл с выбора — панель прячется сама. Задержка гасит переход
  // через зазор между карточкой и панелью, чтобы она не мигала закрытием.
  let hideTimer = null;
  function cancelHide() {
    clearTimeout(hideTimer);
  }
  function scheduleHide() {
    if (popEl.hidden) return;
    cancelHide();
    hideTimer = setTimeout(closePop, 250);
  }
  root.addEventListener("mouseenter", cancelHide);
  root.addEventListener("mouseleave", scheduleHide);
  popEl.addEventListener("mouseenter", cancelHide);
  popEl.addEventListener("mouseleave", scheduleHide);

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
      (t) => `<button class="kq-type ${t.key === type ? "on" : ""}" data-type="${t.key}" type="button">${svgWrap(t.icon)}<span>${esc(t.label)}</span></button>`,
    ).join("");
  }

  function paintResults(list) {
    lastList = list;
    if (!list.length) {
      resultsEl.innerHTML = `<div class="kq-hint">Ничего не нашлось</div>`;
      placePop();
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
    placePop();
  }

  function paintSearching() {
    lastList = [];
    openPop();
    resultsEl.innerHTML = `<div class="kq-hint">Ищу…</div>`;
    placePop();
  }

  // Каталоги публичные, ключей не требуется. Таймауты — щедрые, но конечные.
  //
  // Порядок провайдеров подобран по живой доступности сетей (у части
  // провайдеров TCP до API-хостов блокируется — см. диагностик у ниже):
  //   фильмы/сериалы/игры: IMDb suggestion → запасной Cinemeta;
  //   аниме/манга:         AniList GraphQL → запасной Jikan;
  //   книги:               OpenLibrary.
  // Постер берётся из ответа каталога: хосты картинок (m.media-amazon.com,
  // s4.anilist.co, covers.openlibrary.org) доступны, даже когда API заблокирован.

  const IMDb_Q_RU = {
    feature: "фильм",
    "TV movie": "тв-фильм",
    "TV series": "сериал",
    "TV mini series": "мини-сериал",
    short: "короткометражка",
    "TV short": "тв-короткометражка",
    video: "видео",
    "video game": "игра",
  };
  const IMDb_Q_FOR_TYPE = {
    movie: new Set(["feature", "TV movie", "short", "TV short", "video"]),
    series: new Set(["TV series", "TV mini series"]),
    game: new Set(["video game"]),
  };

  /** IMDb suggestion: один поиск покрывает фильмы, сериалы и игры. */
  async function searchImdb(q, filter) {
    const res = await ctx.plugin.request(`https://v2.sg.media-imdb.com/suggestion/${encodeURIComponent(q[0].toLowerCase())}/${encodeURIComponent(q)}.json`, { timeout: 15000 });
    if (!res.ok) throw new Error(`catalog ${res.status}`);
    const data = await res.json();
    return (data.d || [])
      .filter((x) => !filter || filter.has(x.q))
      .slice(0, 6)
      .map((x) => ({
        title: x.l,
        meta: [x.y, IMDb_Q_RU[x.q] || x.q].filter(Boolean).join(" · "),
        year: x.y || null,
        cover: x.i?.imageUrl || "",
        provider: "cinemeta", // id — в пространстве imdb/tt, как у Cinemeta
        externalId: String(x.id || ""),
        sourceUrl: x.id ? `https://www.imdb.com/title/${x.id}/` : "",
      }));
  }

  /** AniList GraphQL: аниме и манга с обложками, без ключей. */
  async function searchAniList(mediaType, q) {
    const res = await ctx.plugin.request("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        query:
          "query ($search: String, $type: MediaType) { Page(perPage: 6) { media(search: $search, type: $type) { id title { romaji english } seasonYear format coverImage { medium } siteUrl } } }",
        variables: { search: q, type: mediaType },
      }),
      timeout: 15000,
    });
    if (!res.ok) throw new Error(`catalog ${res.status}`);
    const data = await res.json();
    return (data.data?.Page?.media || []).slice(0, 6).map((m) => ({
      title: m.title?.romaji || m.title?.english || "",
      meta: [m.seasonYear, m.format].filter(Boolean).join(" · "),
      year: m.seasonYear || null,
      cover: m.coverImage?.medium || "",
      provider: null, // id AniList ≠ id MAL: без провайдера, обложка уже в карточке
      externalId: "",
      sourceUrl: m.siteUrl || "",
    }));
  }

  async function searchCinemeta(kind, q) {
    // Формат как у самого KnigaY: /catalog/{тип}/top/search={запрос}.json.
    // Старый путь /search/{тип}/{запрос}.json теперь отдаёт 404.
    const res = await ctx.plugin.request(`https://v3-cinemeta.strem.io/catalog/${encodeURIComponent(kind)}/top/search=${encodeURIComponent(q)}.json`, { timeout: 15000 });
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

  /**
   * Поиск с запасными провайдерами: основной → запасной. Список пуст или
   * транспорт упал — пробуем следующий; если всё молчит — честная ошибка
   * с последней причиной. Пустой результат НЕ считается сбоем: поиск
   * ответил «ничего нет» — показываем «Ничего не нашлось».
   */
  async function searchWithFallbacks(type, q) {
    const chains = {
      movie: [() => searchImdb(q, IMDb_Q_FOR_TYPE.movie), () => searchCinemeta("movie", q)],
      series: [() => searchImdb(q, IMDb_Q_FOR_TYPE.series), () => searchCinemeta("series", q)],
      game: [() => searchImdb(q, IMDb_Q_FOR_TYPE.game)],
      anime: [() => searchAniList("ANIME", q), () => searchJikan("anime", q)],
      manga: [() => searchAniList("MANGA", q), () => searchJikan("manga", q)],
      book: [() => searchBooks(q)],
    }[type] || [];
    let lastError = null;
    for (const tryProvider of chains) {
      try {
        const list = await tryProvider();
        if (list.length) return list;
        lastError = null; // провайдер ответил «пусто» — это не сбой
      } catch (e) {
        lastError = e;
      }
    }
    if (lastError) throw lastError;
    return [];
  }

  // Свежий поиск: с дебаунсом на печатание и отсечением устаревших ответов.
  function search(q) {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const my = ++seq;
      paintSearching();
      try {
        const list = await searchWithFallbacks(type, q);
        if (my !== seq) return;
        paintResults(list);
      } catch (e) {
        if (my !== seq) return;
        resultsEl.innerHTML = `<div class="kq-hint kq-err">${esc(netErr(e))}</div>`;
        placePop();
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
      closePop();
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
    closePop();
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
      closePop();
      status("");
      return;
    }
    search(q);
  });
  queryEl.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      seq++;
      clearTimeout(timer);
      resultsEl.innerHTML = "";
      closePop();
      return;
    }
    if (e.key !== "Enter") return;
    clearTimeout(timer);
    const q = queryEl.value.trim();
    if (q.length >= 2) search(q);
  });
  // Фокус ушёл в другой виджет — прячем панель. relatedTarget=null (клик по
  // непофокусируемому месту внутри панели или сквозь стол) не прячет.
  root.addEventListener("focusout", (e) => {
    if (e.relatedTarget && !root.contains(e.relatedTarget)) closePop();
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
    // Таймеры дебаунса и авто-скрытия — единственные внешние ресурсы.
    destroy() {
      clearTimeout(timer);
      cancelHide();
      seq++;
    },
  };
}
