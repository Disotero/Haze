import { displayName, targetDisplay } from "../shared/displays.js";
import { WIDGETS } from "../shared/presets.js";

const el = (name, cls, text) => {
  const node = document.createElement(name);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
};

function screenPreview(info) {
  const diagram = el("div", "screen-map");
  diagram.setAttribute("aria-hidden", "true");
  const rects = info.screens.map((d) => d.bounds);
  const x = Math.min(...rects.map((b) => b.x));
  const y = Math.min(...rects.map((b) => b.y));
  const width = Math.max(...rects.map((b) => b.x + b.width)) - x;
  const height = Math.max(...rects.map((b) => b.y + b.height)) - y;
  const scale = Math.min(290 / width, 134 / height);
  Object.assign(diagram.style, { width: width * scale + "px", height: height * scale + "px" });
  info.screens.forEach((d, i) => {
    const b = d.bounds;
    const block = el("div", "screen-shape" + (d.primary ? " primary" : ""), String(i + 1));
    Object.assign(block.style, {
      left: (b.x - x) * scale + "px", top: (b.y - y) * scale + "px",
      width: b.width * scale + "px", height: b.height * scale + "px",
    });
    diagram.append(block);
  });
  return diagram;
}

export function renderDisplays(s, info, plugins, save, choice) {
  const $ = (id) => document.getElementById(id);
  const all = s.displayMode === "all";
  const multiple = info.screens.length > 1;
  choice($("displayMode"), s.displayMode, (displayMode) => save({ displayMode }));
  const legend = el("div", "screen-legend");
  info.screens.forEach((d, i) => {
    const item = el("div", "screen-info");
    const width = Math.round(d.bounds.width * d.scale);
    const height = Math.round(d.bounds.height * d.scale);
    item.append(el("b", "", displayName(d, i)), el("small", "", width + " × " + height + " · " + Math.round(100 * d.scale) + "%"));
    legend.append(item);
  });
  $("displayPreview").replaceChildren(screenPreview(info), legend);
  $("displayHint").textContent = !all ? "Обои и виджеты Haze остаются на основном экране. Назначения для других экранов сохраняются." :
    !multiple ? "Подключи второй экран в режиме расширения. Сохранённые виджеты вернутся на него автоматически." :
    "Фон одинаковый на всех экранах. Виджеты можно перенести и через правый клик. Док и инфо-панель остаются на основном.";
  const names = new Map(Object.entries(WIDGETS).map(([id, [name]]) => [id, name]));
  for (const p of plugins) if (!p.error) names.set(p.id, p.name || p.id);
  for (const [id, launcher] of Object.entries(s.launchers)) names.set(id, launcher.title || "Панель приложений");
  const rows = [];
  for (const [id, name] of names) {
    if (!s.widgets[id] && !s.launchers[id]) continue;
    const row = el("label", "row");
    const title = el("span", "", name);
    const select = el("select");
    select.setAttribute("aria-label", "Экран для виджета «" + name + "»");
    select.dataset.route = id;
    const preferred = s.widgetDisplays[id];
    const missing = preferred && !info.screens.some((d) => d.id === preferred);
    if (missing) {
      title.append(el("small", "", "Экран отключён. Временно на основном."));
      select.add(new Option("Ждать подключения", preferred));
    }
    info.screens.forEach((d, i) => select.add(new Option("Экран " + (i + 1) + (d.primary ? " · основной" : ""), d.id)));
    select.value = missing ? preferred : targetDisplay(s, info, id);
    select.addEventListener("change", async () => {
      const widgetDisplays = { ...s.widgetDisplays };
      if (select.value === info.primary) delete widgetDisplays[id];
      else widgetDisplays[id] = select.value;
      await save({ widgetDisplays });
      for (const next of $("screenRoutes").querySelectorAll("select")) {
        if (next.dataset.route === id) next.focus({ preventScroll: true });
      }
    });
    row.append(title, select);
    rows.push(row);
  }
  $("screenRoutes").replaceChildren(...rows);
  $("displayAssignments").hidden = !all || (!multiple && !Object.keys(s.widgetDisplays).length);
  $("screenRoutes").hidden = !rows.length;
  $("noWidgets").hidden = Boolean(rows.length);
}
