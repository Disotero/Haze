// An example widget plugin: self-contained, no imports from Haze — only the
// shared ctx and its own cfg. See docs/PLUGINS.md for the full contract.
const pad = (n) => String(n).padStart(2, "0");

export default function helloClock(ctx) {
  const root = document.createElement("div");
  root.className = "widget w-hello-clock";
  root.innerHTML = `
    <div class="glass">
      <div class="hc-time num"></div>
      <div class="hc-label muted"></div>
    </div>`;

  const time = root.querySelector(".hc-time");
  const label = root.querySelector(".hc-label");

  function paint() {
    const d = new Date();
    time.textContent = ctx.plugin.cfg.seconds
      ? `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
      : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    label.textContent = ctx.plugin.cfg.label || "";
  }

  return {
    el: root,
    update(kind) {
      if (kind === "init" || kind === "settings" || kind === "tick") paint();
    },
  };
}
