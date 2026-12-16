// An example plugin that reuses Haze's news bridge — no network of its own.
// window.cozy.feed("news", { kind: "search", value }) is fetched and parsed
// in the main process, with its whitelists; the plugin only paints.
// Polling rides on tick(): the frequency follows the app's own pacing for
// free (slower on a weak PC, frozen in game mode).
export default function myFeed(ctx) {
  const root = document.createElement("div");
  root.className = "widget w-my-feed";
  root.innerHTML = `<div class="glass"><div class="mf-title"></div><ul class="mf-list"></ul></div>`;

  const title = root.querySelector(".mf-title");
  const list = root.querySelector(".mf-list");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  let items = [];

  function paint() {
    title.textContent = ctx.plugin.cfg.title || "Лента";
    list.innerHTML = items.map((i) => `<li><span>${esc(i.title)}</span></li>`).join("");
  }

  async function load() {
    try {
      const d = await window.cozy.feed("news", { kind: "search", value: ctx.plugin.cfg.query || "space" });
      const doc = new DOMParser().parseFromString(d.xml || "", "text/xml");
      // Google News returns RSS <item><title>; the CDATA armor comes off in textContent.
      items = [...doc.querySelectorAll("item > title")]
        .slice(0, Math.min(10, Number(ctx.plugin.cfg.count) || 5))
        .map((t) => ({ title: String(t.textContent).replace(/<!\[CDATA\[|\]\]>/g, "").trim() }))
        .filter((i) => i.title);
    } catch (e) {
      console.error("[my-feed]", e);
    }
    paint();
  }

  let last = 0;
  return {
    el: root,
    update(kind) {
      if (kind === "init" || kind === "settings") paint();
      if (kind === "tick" && Date.now() - last > 600000) {
        last = Date.now();
        load();
      }
    },
  };
}
