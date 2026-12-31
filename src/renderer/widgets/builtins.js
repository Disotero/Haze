// The built-in widgets, registered exactly like plugins register: one
// registry, one code path. The literal that used to live in widgets.js
// moved here one line per widget, unchanged.

import { profileWidget, worldWidget, bigClockWidget, playerWidget, weatherWidget, statsWidget } from "./basic.js";
import * as extra from "./extra.js";
import * as tools from "./tools.js";
import * as feeds from "./feedwidgets.js";
import { newsWidget } from "./news.js";
import { newYearWidget, winterGlobeWidget } from "./winter.js";
import { soundWidget } from "./viz.js";

export function registerBuiltins(registry) {
  registry.register("newYear", newYearWidget);
  registry.register("winterGlobe", winterGlobeWidget);
  registry.register("profile", profileWidget);
  registry.register("worldClock", worldWidget);
  registry.register("bigClock", bigClockWidget);
  registry.register("player", playerWidget);
  registry.register("weather", weatherWidget);
  registry.register("stats", statsWidget);
  registry.register("calendar", extra.calendarWidget);
  registry.register("analog", extra.analogWidget);
  registry.register("notes", extra.notesWidget);
  registry.register("todo", extra.todoWidget);
  registry.register("pomodoro", extra.pomodoroWidget);
  registry.register("net", tools.netWidget);
  registry.register("quote", tools.quoteWidget);
  registry.register("photo", tools.photoWidget);
  registry.register("search", tools.searchWidget);
  registry.register("converter", tools.converterWidget);
  registry.register("esports", feeds.esportsWidget);
  registry.register("stocks", feeds.stocksWidget);
  registry.register("sports", feeds.sportsWidget);
  registry.register("phone", feeds.phoneWidget);
  registry.register("news", newsWidget);
  registry.register("sound", soundWidget);
}
