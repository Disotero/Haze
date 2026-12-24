// Moneta: быстрая операция — доход/расход в три касания прямо с рабочего стола.
// Категории и счёт читаются из локальной базы Moneta, запись уходит через
// брокер (грант «Локальные базы»), схема и пути проверяет main (src/main/quickdb.js).

export default function monetaQuick(ctx) {
  const MINUS_ICON = '<path d="M5 12h14"/>';
  const PLUS_ICON = '<path d="M12 5v14M5 12h14"/>';
  const WALLET_ICON = '<path d="M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2H3"/><circle cx="16" cy="14" r="1"/>';
  const CART_ICON = '<circle cx="9" cy="20" r="1.6"/><circle cx="17" cy="20" r="1.6"/><path d="M3 4h2l2.5 11h10L20 8H6"/>';
  const CHAT_ICON = '<path d="M21 12a8 8 0 0 1-8 8H4l2.5-3A8 8 0 1 1 21 12z"/>';
  const CHEV_ICON = '<path d="m9 5 7 7-7 7"/>';
  const svgWrap = (inner, cls = "") => `<svg class="mq-svg ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${inner}</svg>`;

  const root = document.createElement("div");
  root.className = "widget w-moneta-quick";
  root.setAttribute("data-focus", "");
  root.innerHTML = `
    <div class="glass">
      <div class="mq-head"><span class="mq-appicon">${svgWrap(WALLET_ICON)}</span><b class="mq-title">Moneta</b><span class="mq-chev">${svgWrap(CHEV_ICON)}</span></div>
      <div class="mq-types">
        <button class="mq-type" data-type="expense" type="button">${svgWrap(MINUS_ICON)}<span>Расход</span></button>
        <button class="mq-type" data-type="income" type="button">${svgWrap(PLUS_ICON)}<span>Доход</span></button>
      </div>
      <input class="mq-amount num" inputmode="decimal" placeholder="0 ₽" autocomplete="off" spellcheck="false" />
      <div class="mq-field mq-catfield">
        <span class="mq-ficon">${svgWrap(CART_ICON)}</span>
        <button class="mq-catbtn" type="button"><span class="mq-catname">категория…</span>${svgWrap('<path d="m6 9 6 6 6-6"/>')}</button>
        <div class="mq-catlist" hidden></div>
      </div>
      <div class="mq-field"><span class="mq-ficon">${svgWrap(CHAT_ICON)}</span><input class="mq-note" placeholder="комментарий (не обязательно)" autocomplete="off" spellcheck="false" /></div>
      <button class="mq-add" type="button">${svgWrap(PLUS_ICON)}<span>Записать</span></button>
      <div class="mq-status"></div>
    </div>`;

  const $ = (sel) => root.querySelector(sel);
  const typeBtns = [...root.querySelectorAll(".mq-type")];
  const amountEl = $(".mq-amount");
  const catFieldEl = $(".mq-catfield");
  const catBtnEl = $(".mq-catbtn");
  const catNameEl = $(".mq-catname");
  const catListEl = $(".mq-catlist");
  const noteEl = $(".mq-note");
  const addBtn = $(".mq-add");
  const statusEl = $(".mq-status");

  let type = ctx.plugin.cfg.defaultType === "income" ? "income" : "expense";
  let categories = [];
  let catError = "";
  let busy = false;

  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  function paintTypes() {
    for (const b of typeBtns) b.classList.toggle("on", b.dataset.type === type);
  }

  // Категории: кастомный список внутри карточки вместо нативного select —
  // в no-activate окне нативный дропдаун открывается и мгновенно закрывается.
  let catId = null;
  let catOpen = false;

  function currentCatList() {
    return categories.filter((c) => c.type === type);
  }

  // Список — оверлей вне раскладки; у нижнего края экрана раскрывается вверх.
  function placeCat() {
    const r = catFieldEl.getBoundingClientRect();
    const up = r.bottom + 5 + catListEl.offsetHeight > innerHeight - 8;
    root.classList.toggle("mq-up", up);
  }

  function paintCategoryField() {
    const list = currentCatList();
    const saved = Number(ctx.plugin.cfg[`category_${type}`]);
    if (saved && list.some((c) => c.id === saved)) catId = saved;
    if (catId && !list.some((c) => c.id === catId)) catId = list.length ? list[0].id : null;
    catNameEl.textContent = catError || (catId ? (list.find((c) => c.id === catId)?.name ?? "") : list.length ? "категория…" : "нет категорий");
    catListEl.innerHTML = list
      .map((c) => `<button class="mq-catitem ${c.id === catId ? "on" : ""}" data-id="${c.id}" type="button">${esc(c.name)}</button>`)
      .join("");
    const open = catOpen && list.length > 0;
    catListEl.hidden = !open;
    catFieldEl.classList.toggle("open", open);
    catFieldEl.classList.toggle("err", Boolean(catError));
    root.classList.toggle("mq-pop-open", open);
    if (open) placeCat();
    else root.classList.remove("mq-up");
  }

  function closeCatList() {
    if (!catOpen) return;
    catOpen = false;
    catFieldEl.classList.remove("open");
    catListEl.hidden = true;
    root.classList.remove("mq-pop-open", "mq-up");
  }

  function status(text, cls = "") {
    statusEl.textContent = text || "";
    statusEl.className = `mq-status ${cls}`;
  }

  async function loadCategories() {
    try {
      categories = await ctx.plugin.action("quickdb:categories", {});
      catError = "";
    } catch (e) {
      categories = [];
      catError = /разрешени/i.test(e.message)
        ? "включите «Локальные базы» в настройках Haze"
        : e.message.replace(/^plugin:broker: /, "").replace(/^quickdb: /, "");
    }
    catId = null;
    paintCategoryField();
  }

  async function submit() {
    if (busy) return;
    const amount = Number(String(amountEl.value).replace(/\s/g, "").replace(",", "."));
    if (!Number.isFinite(amount) || amount <= 0) {
      status("Введите сумму", "err");
      return;
    }
    if (!catId) {
      status(catError || "Выберите категорию", "err");
      return;
    }
    busy = true;
    addBtn.disabled = true;
    try {
      await ctx.plugin.action("quickadd:moneta", {
        type,
        amount,
        categoryId: catId,
        note: noteEl.value.trim(),
      });
      ctx.plugin.setCfg({ [`category_${type}`]: catId });
      amountEl.value = "";
      noteEl.value = "";
      status(`Готово ✓ ${new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`, "ok");
    } catch (e) {
      status(e.message.replace(/^plugin:broker: /, "").replace(/^quickadd:moneta: /, ""), "err");
    } finally {
      busy = false;
      addBtn.disabled = false;
    }
  }

  typeBtns.forEach((b) =>
    b.addEventListener("click", () => {
      type = b.dataset.type;
      catId = null;
      paintTypes();
      paintCategoryField();
    }),
  );
  addBtn.addEventListener("click", submit);
  amountEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") submit();
  });
  noteEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") submit();
  });
  catBtnEl.addEventListener("click", () => {
    catOpen = !catOpen;
    paintCategoryField();
  });
  catListEl.addEventListener("click", (e) => {
    const item = e.target.closest(".mq-catitem");
    if (!item) return;
    catId = Number(item.dataset.id);
    catOpen = false;
    paintCategoryField();
    ctx.plugin.setCfg({ [`category_${type}`]: catId });
  });
  // Клик мимо списка закрывает его.
  root.addEventListener("click", (e) => {
    if (catOpen && !e.target.closest(".mq-catfield")) closeCatList();
  });

  return {
    el: root,
    update(kind) {
      if (kind === "init") {
        paintTypes();
        paintCategoryField();
        void loadCategories();
      }
      if (kind === "settings") {
        paintCategoryField();
      }
    },
    // Все слушатели висят на элементах самой карточки — с её удалением
    // уходят сами; внешних подписок и таймеров у виджета нет.
  };
}
