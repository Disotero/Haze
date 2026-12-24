// Moneta: быстрая операция — доход/расход в три касания прямо с рабочего стола.
// Категории и счёт читаются из локальной базы Moneta, запись уходит через
// брокер (грант «Локальные базы»), схема и пути проверяет main (src/main/quickdb.js).

export default function monetaQuick(ctx) {
  const root = document.createElement("div");
  root.className = "widget w-moneta-quick";
  root.setAttribute("data-focus", "");
  root.innerHTML = `
    <div class="glass">
      <div class="mq-head"><span class="mq-title">Moneta</span></div>
      <div class="mq-types">
        <button class="mq-type" data-type="expense" type="button">− расход</button>
        <button class="mq-type" data-type="income" type="button">+ доход</button>
      </div>
      <input class="mq-amount num" inputmode="decimal" placeholder="0" autocomplete="off" spellcheck="false" />
      <select class="mq-category"></select>
      <input class="mq-note" placeholder="комментарий (не обязательно)" autocomplete="off" spellcheck="false" />
      <button class="mq-add" type="button">Записать</button>
      <div class="mq-status"></div>
    </div>`;

  const $ = (sel) => root.querySelector(sel);
  const typeBtns = [...root.querySelectorAll(".mq-type")];
  const amountEl = $(".mq-amount");
  const catEl = $(".mq-category");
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

  function paintCategories() {
    const list = categories.filter((c) => c.type === type);
    if (!list.length) {
      catEl.innerHTML = `<option value="">${esc(catError || "нет категорий")}</option>`;
      catEl.disabled = true;
      return;
    }
    catEl.disabled = false;
    catEl.innerHTML = list.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("");
    const saved = Number(ctx.plugin.cfg[`category_${type}`]);
    if (saved && list.some((c) => c.id === saved)) catEl.value = String(saved);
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
    paintCategories();
  }

  function rememberCategory() {
    const id = Number(catEl.value);
    if (id) ctx.plugin.setCfg({ [`category_${type}`]: id });
  }

  async function submit() {
    if (busy) return;
    const amount = Number(String(amountEl.value).replace(/\s/g, "").replace(",", "."));
    if (!Number.isFinite(amount) || amount <= 0) {
      status("Введите сумму", "err");
      return;
    }
    if (!catEl.value) {
      status(catError || "Выберите категорию", "err");
      return;
    }
    busy = true;
    addBtn.disabled = true;
    try {
      await ctx.plugin.action("quickadd:moneta", {
        type,
        amount,
        categoryId: Number(catEl.value),
        note: noteEl.value.trim(),
      });
      rememberCategory();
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
      paintTypes();
      paintCategories();
    }),
  );
  addBtn.addEventListener("click", submit);
  amountEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") submit();
  });
  noteEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") submit();
  });
  catEl.addEventListener("change", rememberCategory);

  return {
    el: root,
    update(kind) {
      if (kind === "init") {
        paintTypes();
        paintCategories();
        void loadCategories();
      }
      if (kind === "settings") {
        paintCategories();
      }
    },
    // Все слушатели висят на элементах самой карточки — с её удалением
    // уходят сами; внешних подписок и таймеров у виджета нет.
  };
}
