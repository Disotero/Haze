import { h, pad, plural } from "./dom.js";

// Use the user's civil New Year, not UTC or a hard-coded release year.
// Ceil keeps "00:00:00" from appearing a second before midnight.
export function newYearState(now = new Date()) {
  const year = now.getFullYear();
  if (now.getMonth() === 0 && now.getDate() === 1) return { year, greeting: true };
  const seconds = Math.ceil((new Date(year + 1, 0, 1) - now) / 1000);
  const days = Math.floor(seconds / 86400);
  const time = [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60].map(pad).join(":");
  return { year: year + 1, greeting: false, days, time };
}

export function newYearWidget() {
  const el = h('<div class="widget w-newyear"><div class="glass">' +
    '<svg class="ny-branch" aria-hidden="true" viewBox="0 0 124 110">' +
    '<g fill="none" stroke="#90bda6" stroke-width="2.4" stroke-linecap="round">' +
    '<path d="M125 2Q91 13 40 37M113 6L68 6M99 13L62 22M109 10Q98 43 90 54M82 20L65 41M64 27L44 25M119 5L114 38"/>' +
    '<path d="M95 7L83 1M87 7L75 1M78 6L69 1M81 6L69 12M92 8L80 13M80 18L63 15M74 20L55 18M64 22L49 22M72 21L57 29M60 26L40 31M47 35L33 33M56 32L40 42M72 30L58 35M69 37L57 45M71 30L69 48M79 24L76 40M101 26L91 36M98 37L84 47M97 40L97 55M101 30L102 48M106 20L105 37M116 22L109 32M115 27L121 45" stroke-width="1.5"/>' +
    '</g><path d="M87 26V56" stroke="#e2bb79"/><rect x="83" y="52" width="8" height="8" rx="2" fill="#dfb166"/>' +
    '<circle cx="87" cy="73" r="16" fill="#be4c40"/><path d="M72 69Q87 80 102 69M72 75Q87 86 102 75" stroke="#ffdda3" stroke-width="2" fill="none"/>' +
    '<circle cx="81" cy="65" r="3" fill="#f3a292"/><g fill="#eaba70"><circle cx="59" cy="30" r="3"/><circle cx="64" cy="33" r="2"/><circle cx="110" cy="21" r="3"/></g></svg>' +
    '<div class="ny-title"></div><strong class="ny-days"></strong><time class="ny-time"></time></div></div>');
  const title = el.querySelector(".ny-title");
  const days = el.querySelector(".ny-days");
  const timer = el.querySelector(".ny-time");
  let previous = "";
  return { el, update(kind) {
    if (kind !== "init" && kind !== "tick") return;
    const state = newYearState();
    const key = [state.year, state.days, state.greeting].join("/");
    if (key !== previous) {
      previous = key;
      el.classList.toggle("celebrating", state.greeting);
      title.textContent = state.greeting ? "С Новым годом!" : "До Нового года";
      days.textContent = state.greeting ? String(state.year) : state.days ?
        state.days + " " + plural(state.days, "день", "дня", "дней") : "Сегодня";
      timer.hidden = state.greeting;
    }
    if (!state.greeting) timer.textContent = state.time;
  } };
}

// Draw snow in the SVG's own coordinate system: no canvas loop or network.
const fir = (x, y, scale, color) =>
  '<g transform="translate(' + x + ' ' + y + ') scale(' + scale + ')" fill="' + color + '">' +
  '<path d="M0 -52L-11 -29L-6 -30L-16 -14L-9 -16L-20 1L20 1L10 -15L16 -14L6 -30L11 -29Z"/>' +
  '<path fill="#d2e8ec" d="M0 -52L-11 -29L-5 -33L-3 -32L0 -36L3 -32L6 -33L11 -29Z M-7 -26L-16 -14L-11 -17L-8 -16L-5 -20L-2 -18Z"/></g>';

function snowfall() {
  let snow = "";
  for (let i = 0; i < 38; i++) {
    const x = 26 + (i * 71) % 174;
    const y = 16 + (i * 53) % 168;
    snow += '<circle cx="' + x + '" cy="' + y + '" r="' + (0.65 + (i % 4) * 0.34).toFixed(2) + '"/>';
  }
  return '<g fill="#f8ffff" class="globe-snow">' + snow + '<g transform="translate(0 -168)">' + snow + '</g></g>';
}

export function winterGlobeWidget() {
  const el = h('<div class="widget w-snowglobe"><div class="glass" role="button" tabindex="0" aria-label="Встряхнуть снежный шар" title="Встряхнуть шар">' +
    '<svg viewBox="0 0 224 220" aria-hidden="true"><defs>' +
    '<clipPath id="snow-bowl"><circle cx="112" cy="101" r="89"/></clipPath>' +
    '<linearGradient id="snow-sky" x2="0" y2="1"><stop stop-color="#122942"/><stop offset="1" stop-color="#518995"/></linearGradient>' +
    '<linearGradient id="snow-base"><stop stop-color="#6e3428"/><stop offset=".35" stop-color="#bb7146"/><stop offset=".8" stop-color="#8f492f"/><stop offset="1" stop-color="#592619"/></linearGradient></defs>' +
    '<ellipse cx="112" cy="205" rx="79" ry="7" fill="#071729" opacity=".19"/>' +
    '<g class="globe-sphere"><g clip-path="url(#snow-bowl)"><path fill="url(#snow-sky)" d="M20 10H204V194H20Z"/>' +
    '<circle cx="144" cy="57" r="16" fill="#ffe1a1"/><circle cx="144" cy="57" r="20" fill="#ffe1a1" opacity=".1"/>' +
    '<path d="M12 124L64 57L95 99L120 70L171 123L196 81L226 120V165H10Z" fill="#578095"/>' +
    '<path d="M31 101L64 57L83 83L66 74L62 79L57 75L48 88L45 85ZM99 94L120 70L143 94L121 82L118 86L112 84Z" fill="#cfe5ea"/>' +
    '<path d="M11 132Q62 104 116 127T211 122V198H10Z" fill="#b9dae5"/>' +
    fir(37,130,0.83,"#244956") + fir(60,130,1.15,"#27515c") + fir(86,123,0.57,"#315b64") + fir(178,132,0.97,"#234a53") +
    '<path d="M91 125L113 103L137 123V148H91Z" fill="#a95436"/><path d="M137 123H164V148H137Z" fill="#663224"/>' +
    '<path d="M114 101H142L168 124H137Z" fill="#83b8cd"/><path d="M139 103V91H146V112" fill="#873c2c"/>' +
    '<path d="M86 126L113 100H141L166 122H138L113 102L88 128Z" fill="#e9fbff" stroke="#e9fbff" stroke-width="4" stroke-linejoin="round"/>' +
    '<path fill="#f8be5b" d="M100 125H109V136H100ZM122 125H130V136H122ZM144 128H152V136H144Z"/>' +
    '<path d="M112 144V130H119V144" fill="#512c2c"/><path d="M141 88Q149 80 141 75T142 66" stroke="#dae8eb" stroke-width="3" opacity=".53" fill="none" stroke-linecap="round"/>' +
    '<path d="M12 146Q64 133 119 144T216 135V201H11Z" fill="#ecf8fa"/>' +
    '<path d="M114 143Q121 151 98 157T132 188H161Q113 166 122 159T114 143" fill="#adcfdf"/>' +
    fir(162,164,0.88,"#153f44") + fir(65,162,1.45,"#163f43") + fir(42,160,1.02,"#12353f") +
    '<path d="M58 123Q67 130 74 119M51 137Q68 145 79 133M46 151Q61 163 88 146" stroke="#ecc484" fill="none"/>' +
    '<g fill="#ffcc78"><circle cx="61" cy="124" r="2"/><circle cx="71" cy="122" r="2"/><circle cx="54" cy="138" r="2"/><circle cx="73" cy="138" r="2"/><circle cx="62" cy="155" r="2"/><circle cx="84" cy="149" r="2"/></g>' +
    '<path d="M65 76L68 84L76 84L69 89L72 97L65 92L58 97L61 89L54 84L62 84Z" fill="#f6c871"/>' +
    '<path d="M10 158Q62 152 94 174T219 154V210H10Z" fill="#daedf4"/>' +
    snowfall() + '</g><circle cx="112" cy="101" r="90" fill="none" stroke="#e6fcff" stroke-width="3"/>' +
    '<path d="M36 83A78 78 0 0 1 77 31M33 95L33 100" fill="none" stroke="#f8ffff" stroke-width="5" opacity=".55" stroke-linecap="round"/></g>' +
    '<path fill="url(#snow-base)" d="M55 175Q112 183 169 175L181 202Q113 215 43 202Z"/>' +
    '<path stroke="#eab878" stroke-width="3" fill="none" d="M54 177Q112 186 170 177M44 200Q112 211 180 200"/>' +
    '<path stroke="#ffdc99" stroke-width="1.8" stroke-linecap="round" fill="none" d="M112 187V201M106 190L118 198M106 198L118 190M99 194H84M125 194H140"/></svg></div></div>');
  const bowl = el.querySelector(".glass");
  const snow = el.querySelector(".globe-snow");
  function shake() {
    if (!el.isConnected) return;
    el.classList.remove("shaking");
    void bowl.offsetWidth;
    el.classList.add("shaking");
    for (const animation of snow.getAnimations()) animation.playbackRate = 4;
  }
  bowl.addEventListener("click", shake);
  bowl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); shake(); }
  });
  bowl.addEventListener("animationend", (event) => {
    if (event.animationName !== "bowl-rock") return;
    el.classList.remove("shaking");
    for (const animation of snow.getAnimations()) animation.playbackRate = 1;
  });
  return { el };
}
