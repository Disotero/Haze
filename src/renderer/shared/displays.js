// Empty or disconnected assignments follow the primary display temporarily.
// Never erase the stored choice on a hot-unplug.
export function targetDisplay(settings, info, id) {
  const preferred = settings.widgetDisplays?.[id];
  return settings.displayMode === "all" && info.screens.some((d) => d.id === preferred) ? preferred : info.primary;
}

export function displayName(d, i) {
  return "Экран " + (i + 1) + (d.label ? " · " + d.label : "") + (d.primary ? " (основной)" : "");
}

export function displayMenu(ctx, id) {
  const info = ctx.displays;
  if (ctx.s.displayMode !== "all" || !info || info.screens.length < 2) return [];
  return [{
    label: "Перенести на экран",
    submenu: info.screens.map((d, i) => ({
      id: "display:" + d.id, label: displayName(d, i).slice(0, 180), radio: true,
      checked: targetDisplay(ctx.s, info, id) === d.id,
    })),
  }];
}

export function moveWidget(ctx, id, choice) {
  if (!choice?.startsWith("display:")) return;
  const d = ctx.displays.screens.find((screen) => screen.id === choice.slice(8));
  if (d) return ctx.saveEntry("widgetDisplays", id, d.primary ? undefined : d.id);
}
