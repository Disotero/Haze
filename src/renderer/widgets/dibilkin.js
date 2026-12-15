// Дебилкин: баланс Мёда, уровень и действия киновечера (сбор, бэклог,
// желаемое, цитата) через публичный API v1 панели. Сеть — только в
// main-процессе (window.cozy.dibilkin*); сюда приходят готовые ответы
// { ok, … | error }. Формы — раскрывающиеся ряды внутри карточки, как у
// виджета акций. POST шлётся только по явному клику; повторный клик, пока
// запрос идёт, ничего не отправляет (второй рубеж — в main-процессе).
import { h, $ } from "./dom.js";
import { icons } from "./icons.js";
import { poller } from "./feedwidgets.js";

const fmtNum = (n) => (typeof n === "number" && Number.isFinite(n) ? n.toLocaleString("ru-RU") : "—");

/** Уровень: подписи и ширина полоски; `level` может не прийти совсем. */
function levelView(lv) {
  if (!lv) return { label: "уровень не посчитан", next: "", width: 0 };
  const label = lv.level != null ? `уровень ${fmtNum(lv.level)}` : "уровень ?";
  const next = lv.nextAt != null ? `до след. — ${fmtNum(lv.nextAt)} Мёда` : "";
  const denom = lv.step || lv.nextAt || 0;
  const width = denom > 0 && lv.progress != null ? Math.max(2, Math.min(100, (lv.progress / denom) * 100)) : 0;
  return { label, next, width };
}

export function dibilkinWidget() {
  const el = h(`
    <div class="widget w-dib feed" data-focus>
      <div class="glass">
        <div class="feed-head">
          <div class="w-title">Дебилкин <span class="muted dib-user"></span></div>
          <button class="icon-btn sm dib-refresh" title="Обновить баланс">${icons.reset}</button>
        </div>

        <div class="dib-status empty" hidden></div>

        <div class="dib-body" hidden>
          <div class="dib-balance">
            <span class="dib-honey">${icons.honey}</span>
            <b class="dib-num">—</b><span class="muted">Мёда</span>
          </div>
          <div class="dib-level">
            <div class="dib-level-row"><span class="muted dib-lvl"></span><span class="muted dib-next"></span></div>
            <div class="dib-bar"><i></i></div>
          </div>
          <div class="muted dib-acc" title=""></div>
        </div>

        <div class="dib-actions">
          <button class="dib-act" data-act="start" title="Начать сбор фильмов на киновечер">${icons.film}<span>Сбор</span></button>
          <button class="dib-act" data-act="backlog" title="Добавить фильм в бэклог">${icons.list}<span>Бэклог</span></button>
          <button class="dib-act" data-act="wishlist" title="Добавить фильм в список желаемого">${icons.heart}<span>Желаемое</span></button>
          <button class="dib-act" data-act="quote" title="Добавить цитату в цитатник">${icons.quote}<span>Цитата</span></button>
        </div>

        <div class="dib-form" data-form="start" hidden>
          <div class="dib-line">
            <div class="seg small dib-mode">
              <button data-v="wheel" class="on">Колесо</button>
              <button data-v="tournament">Турнир</button>
            </div>
            <select class="dib-per" title="Фильмов на участника"></select>
          </div>
          <div class="dib-line dib-confirm" hidden>
            <span class="muted">Это запустит настоящий сбор в панели. Точно?</span>
          </div>
          <div class="dib-line">
            <button class="pill dib-go">Начать сбор</button>
            <button class="pill dib-cancel">Скрыть</button>
          </div>
        </div>

        <div class="dib-form" data-form="backlog" hidden>
          <input class="dib-title" placeholder="Название фильма" maxlength="200" autocomplete="off" spellcheck="false" />
          <div class="dib-line">
            <button class="pill dib-go">В бэклог</button>
            <button class="pill dib-cancel">Скрыть</button>
          </div>
        </div>

        <div class="dib-form" data-form="wishlist" hidden>
          <input class="dib-title" placeholder="Название фильма" maxlength="200" autocomplete="off" spellcheck="false" />
          <div class="dib-line">
            <button class="pill dib-go">В желаемое</button>
            <button class="pill dib-cancel">Скрыть</button>
          </div>
        </div>

        <div class="dib-form" data-form="quote" hidden>
          <input class="dib-author" placeholder="Автор (до 100 символов)" maxlength="100" autocomplete="off" />
          <textarea class="dib-text" placeholder="Текст цитаты (до 1000 символов)" maxlength="1000" rows="3"></textarea>
          <div class="dib-line">
            <button class="pill dib-go">Добавить цитату</button>
            <button class="pill dib-cancel">Скрыть</button>
          </div>
        </div>

        <div class="dib-msg" hidden></div>
      </div>
    </div>`);

  // Селект «фильмов на участника»: 1–10, по умолчанию 5 (как в API).
  const per = $(el, ".dib-per");
  for (let i = 1; i <= 10; i++) {
    const o = document.createElement("option");
    o.value = String(i);
    o.textContent = `${i} ${i === 1 ? "фильм" : i < 5 ? "фильма" : "фильмов"}`;
    if (i === 5) o.selected = true;
    per.append(o);
  }

  // ── состояние ──
  let st = { connected: false, revoked: false, account: null, scopes: [] };
  let balance = null;
  let mode = "wheel";
  let confirming = false;
  // Подключение могло смениться в другом окне (настройки): отразить.
  const offDibilkin = window.cozy.onDibilkin((next) => {
    st = next;
    renderState();
  });

  /** Строка результата действия: успех или понятная ошибка. */
  let msgTimer = 0;
  function note(text, kind = "err", ms = 6000) {
    const box = $(el, ".dib-msg");
    clearTimeout(msgTimer);
    if (!text) return (box.hidden = true);
    box.textContent = text;
    box.className = `dib-msg ${kind}`;
    box.hidden = false;
    msgTimer = setTimeout(() => (box.hidden = true), ms);
  }

  function closeForms() {
    confirming = false;
    $(el, ".dib-confirm").hidden = true;
    for (const f of el.querySelectorAll(".dib-form")) f.hidden = true;
    for (const b of el.querySelectorAll(".dib-act")) b.classList.remove("on");
    for (const b of el.querySelectorAll(".dib-go")) {
      b.disabled = false;
      if (b.closest('[data-form="start"]')) b.textContent = "Начать сбор";
    }
  }

  function openForm(act) {
    const form = $(el, `.dib-form[data-form="${act}"]`);
    const wasOpen = !form.hidden;
    closeForms();
    if (wasOpen) return; // клик по открытой — закрыть
    form.hidden = false;
    $(el, `.dib-act[data-act="${act}"]`).classList.add("on");
    const field = form.querySelector("input, textarea");
    if (field) {
      window.cozy.focusWidgets();
      setTimeout(() => field.focus(), 60);
    }
  }

  function renderState() {
    const status = $(el, ".dib-status");
    status.hidden = st.connected;
    $(el, ".dib-body").hidden = !st.connected;
    $(el, ".dib-user").textContent = st.account?.username || "";
    $(el, ".dib-acc").textContent = st.account
      ? `Discord ${st.account.discordId || "—"} · гильдия ${st.account.guildId || "—"}`
      : "";
    $(el, ".dib-acc").title = st.account
      ? `Права токена: ${st.scopes.map((s) => `${s.scope}${s.granted ? "" : " — нет"}`).join(", ")}`
      : "";
    if (!st.connected) {
      balance = null;
      closeForms();
      // Статические строки без пользовательских данных — но собираем их через
      // DOM-узлы (textContent), чтобы не приносить новых innerHTML-предупреждений.
      status.replaceChildren();
      status.append(
        document.createTextNode(st.revoked ? "Токен отозван или неверен." : "Интеграция не подключена."),
        document.createElement("br"),
      );
      const btn = document.createElement("button");
      btn.className = "pill dib-setup";
      btn.textContent = st.revoked ? "Подключить заново" : "Настроить";
      btn.onclick = () => window.cozy.openSettingsPage("dibilkin");
      status.append(btn);
    }
  }

  function renderBalance() {
    $(el, ".dib-num").textContent = fmtNum(balance?.balance);
    const lv = levelView(balance?.level);
    $(el, ".dib-lvl").textContent = lv.label;
    $(el, ".dib-next").textContent = lv.next;
    $(el, ".dib-bar").hidden = !balance?.level;
    $(el, ".dib-bar i").style.width = `${lv.width}%`;
  }

  async function loadBalance(force = false) {
    if (!st.connected) return;
    const r = await window.cozy.dibilkinBalance(force).catch(() => null);
    if (r?.ok) {
      balance = r.balance;
      renderBalance();
    } else if (r?.error) note(r.error, "err", 5000);
  }

  // Баланс: при инициализации и раз в ~60 секунд (тик виджетов), только
  // пока подключено; одинаковые запросы дедуплицирует main-процесс.
  const poll = poller(60e3, () => loadBalance(false));

  async function refresh() {
    let next;
    try {
      next = await window.cozy.dibilkinStatus();
    } catch {
      return;
    }
    const wasConnected = st.connected;
    st = next;
    renderState();
    if (st.connected && !st.account?.username) {
      const a = await window.cozy.dibilkinAccount(false).catch(() => null);
      if (a?.ok) {
        st = { ...st, account: a.account };
        renderState();
      }
    }
    if (st.connected && (!wasConnected || !balance)) poll.now();
  }

  // ── действия ──

  /** POST по клику: кнопка блокируется на время запроса, повтор — в main. */
  async function send(fn, button) {
    if (button.disabled) return null;
    button.disabled = true;
    const old = button.textContent;
    button.textContent = "…";
    let r;
    try {
      r = await fn();
    } catch (e) {
      r = { ok: false, error: String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "") };
    }
    button.disabled = false;
    button.textContent = old;
    if (r?.ok) closeForms();
    else note(r?.error || "Не получилось", "err", 9000);
    return r;
  }

  // Начать сбор — в два клика: первый показывает подтверждение.
  $(el, '.dib-form[data-form="start"] .dib-go').onclick = async (e) => {
    if (!confirming) {
      confirming = true;
      $(el, ".dib-confirm").hidden = false;
      e.target.textContent = "Точно, начать";
      return;
    }
    const r = await send(() => window.cozy.dibilkinStart(Number(per.value), mode), e.target);
    if (r?.ok) {
      const s = r.start || {};
      const parts = [];
      if (s.collectionId != null) parts.push(`коллекция №${s.collectionId}`);
      if (s.mode) parts.push(s.mode === "tournament" ? "турнир" : "колесо");
      note(`Сбор запущен${parts.length ? ` — ${parts.join(", ")}` : ""}`, "ok", 8000);
    }
  };
  $(el, ".dib-mode").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    mode = b.dataset.v;
    for (const x of $(el, ".dib-mode").querySelectorAll("button")) x.classList.toggle("on", x === b);
  });

  $(el, '.dib-form[data-form="backlog"] .dib-go').onclick = (e) => {
    const input = $(el, '.dib-form[data-form="backlog"] .dib-title');
    const title = input.value.trim();
    if (!title) return note("Введите название фильма");
    if (title.length > 200) return note("Название — до 200 символов");
    send(() => window.cozy.dibilkinBacklog(title), e.target).then((r) => {
      if (r?.ok) note(`«${title}» — в бэклоге`, "ok");
    });
  };

  $(el, '.dib-form[data-form="wishlist"] .dib-go').onclick = (e) => {
    const input = $(el, '.dib-form[data-form="wishlist"] .dib-title');
    const title = input.value.trim();
    if (!title) return note("Введите название фильма");
    if (title.length > 200) return note("Название — до 200 символов");
    send(() => window.cozy.dibilkinWishlist(title), e.target).then((r) => {
      if (r?.ok) note(`«${title}» — в желаемом`, "ok");
    });
  };

  $(el, '.dib-form[data-form="quote"] .dib-go').onclick = (e) => {
    const a = $(el, ".dib-author");
    const t = $(el, ".dib-text");
    if (!a.value.trim() || a.value.trim().length > 100) return note("Автор — до 100 символов");
    if (!t.value.trim() || t.value.trim().length > 1000) return note("Текст — до 1000 символов");
    send(() => window.cozy.dibilkinQuote(a.value, t.value), e.target).then((r) => {
      if (r?.ok) note("Цитата добавлена", "ok");
    });
  };

  // Enter в поле — то же, что кнопка формы (кроме многострочного текста).
  for (const form of el.querySelectorAll(".dib-form")) {
    form.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.target.tagName === "TEXTAREA") return;
      form.querySelector(".dib-go").click();
    });
  }

  // Кнопки действий: пока открыта одна форма, остальные тоже работают —
  // ошибка одного endpoint не блокирует остальные.
  $(el, ".dib-actions").addEventListener("click", (e) => {
    const b = e.target.closest(".dib-act");
    if (!b) return;
    if (!st.connected) {
      note(st.revoked ? "Токен отозван — подключите заново" : "Сначала подключите интеграцию", "err", 5000);
      window.cozy.openSettingsPage("dibilkin");
      return;
    }
    openForm(b.dataset.act);
  });
  $(el, ".dib-refresh").onclick = () => {
    refresh();
    loadBalance(true);
  };
  el.addEventListener("click", (e) => {
    if (e.target.closest(".dib-cancel")) closeForms();
  });

  return {
    el,
    update(kind) {
      if (kind === "init") return refresh();
      if (kind === "tick") poll.tick();
    },
    destroy() {
      offDibilkin();
      clearTimeout(msgTimer);
    },
  };
}
