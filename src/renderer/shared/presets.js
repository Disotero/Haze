// Widget catalog and layout presets.
//
// An arrangement is a list of groups; each group sits against one side of
// the screen and holds columns of widget ids, stacked top to bottom:
//   { anchor: "left" | "right" | "center", valign: "top" | "bottom" | "center", cols: [[id, …], …] }
// Saved per-widget positions (settings.layout) always win over it.

// Most used first: this is the order of the list in the settings.
export const WIDGETS = {
  newYear: ["До Нового года", "Обратный отсчёт по местному времени, с поздравлением 1 января"],
  winterGlobe: ["Снежный шар", "Зимний лес и падающий снег. Нажми на шар, чтобы встряхнуть его"],
  weather: ["Погода", "Температура сейчас и прогноз на день"],
  bigClock: ["Часы и дата", "Календарь, будильники и таймер по нажатию на дату"],
  calendar: ["Календарь", "Месяц с заметками на даты"],
  player: ["Музыка", "Что играет в любом плеере, с кнопками"],
  notes: ["Заметка", "Быстрые записи, сохраняются сами"],
  todo: ["Список дел", "Дела с галочками"],
  stats: ["Нагрузка на ПК", "Процессор, память, батарея или диск"],
  worldClock: ["Мировое время", "Время в других городах"],
  search: ["Поиск", "Google, Яндекс, DuckDuckGo или Bing"],
  news: ["Новости", "Свежие заголовки: РБК, Lenta, BBC, Meduza, Хабр, iXBT…"],
  analog: ["Классические часы", "Циферблат со стрелками"],
  pomodoro: ["Помодоро", "Таймер: 25 минут работы, 5 отдыха"],
  profile: ["Профиль", "Аватар, аптайм, блокировка и выключение"],
  quote: ["Цитата дня", "Новая каждый день, клик — следующая"],
  photo: ["Фоторамка", "Фото или слайд-шоу из папки с выбором рамки"],
  sound: ["Звук", "Спектр того, что играет, — карточка с волной в такт"],
  soundStrip: ["Медиа волна", "Волна по нижнему краю экрана в такт музыке"],
  converter: ["Конвертер картинок", "Перетащи файл — получишь PNG, JPG, WEBP, BMP, ICO или PDF"],
  net: ["Скорость интернета", "Загрузка и отдача сейчас"],
  stocks: ["Акции и крипта", "Котировки Yahoo и Мосбиржи"],
  sports: ["Спорт", "АПЛ, Ла Лига, ЛЧ, РПЛ, НБА, НХЛ"],
  esports: ["Киберспорт", "CS2 с HLTV, Dota 2, Valorant, LoL"],
  phone: ["Телефон", "Фото по USB, заряд по Bluetooth"],
};

export const CLASSIC = [
  { anchor: "left", valign: "top", cols: [["profile", "worldClock"]] },
  { anchor: "right", valign: "bottom", cols: [["bigClock", "player", "weather", "stats"]] },
];

const only = (...ids) => Object.fromEntries(Object.keys(WIDGETS).map((id) => [id, ids.includes(id)]));

export const PRESETS = [
  {
    id: "winter",
    name: "Зимний вечер",
    desc: "Снежный шар, обратный отсчёт, погода и музыка",
    widgets: only("winterGlobe", "newYear", "weather", "player"),
    arrangement: [
      { anchor: "left", valign: "center", cols: [["winterGlobe", "newYear"]] },
      { anchor: "right", valign: "bottom", cols: [["player", "weather"]] },
    ],
  },
  {
    id: "classic",
    name: "Уютная классика",
    desc: "Профиль слева, музыка, погода и система справа",
    widgets: only("profile", "worldClock", "bigClock", "player", "weather", "stats"),
    arrangement: CLASSIC,
  },
  {
    id: "mosaic",
    name: "Мозаика",
    desc: "Две колонки виджетов у левого края",
    widgets: only("profile", "worldClock", "bigClock", "converter", "weather", "player", "stats"),
    arrangement: [{ anchor: "left", valign: "center", cols: [["profile", "worldClock"], ["bigClock", "converter"], ["weather", "player", "stats"]] }],
  },
  {
    id: "minimal",
    name: "Минимализм",
    desc: "Только время и цитата по центру",
    widgets: only("bigClock", "quote", "weather"),
    arrangement: [
      { anchor: "center", valign: "center", cols: [["bigClock", "quote"]] },
      { anchor: "right", valign: "bottom", cols: [["weather"]] },
    ],
  },
  {
    id: "work",
    name: "Работа",
    desc: "Календарь, дела, заметка и помодоро",
    widgets: only("calendar", "todo", "notes", "pomodoro", "stats", "search"),
    arrangement: [
      { anchor: "left", valign: "top", cols: [["calendar", "todo"]] },
      { anchor: "center", valign: "top", cols: [["search"]] },
      { anchor: "right", valign: "top", cols: [["stats", "pomodoro", "notes"]] },
    ],
  },
  {
    id: "mood",
    name: "Атмосфера",
    desc: "Фото, музыка, стрелочные часы и цитата",
    widgets: only("photo", "quote", "analog", "player", "weather"),
    arrangement: [
      { anchor: "left", valign: "bottom", cols: [["photo", "quote"]] },
      { anchor: "right", valign: "bottom", cols: [["analog", "player", "weather"]] },
    ],
  },
  {
    id: "gamer",
    name: "Геймер",
    desc: "Киберспорт, нагрузка на систему и сеть",
    widgets: only("bigClock", "player", "esports", "stats", "net"),
    arrangement: [
      { anchor: "left", valign: "top", cols: [["bigClock", "player"]] },
      { anchor: "right", valign: "top", cols: [["esports", "stats", "net"]] },
    ],
  },
  {
    id: "markets",
    name: "Новости и рынки",
    desc: "Заголовки, котировки, мировое время и погода",
    widgets: only("worldClock", "weather", "news", "stocks"),
    arrangement: [
      { anchor: "left", valign: "top", cols: [["worldClock", "weather"]] },
      { anchor: "right", valign: "top", cols: [["news", "stocks"]] },
    ],
  },
];
