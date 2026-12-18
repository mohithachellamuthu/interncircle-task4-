/* =========================================================
   SKYCAST – Live Weather Intelligence
   Vanilla JavaScript · OpenWeatherMap API
   ========================================================= */

/* ╔═══════════════════════════════════════════════════════╗
   ║  CONFIGURATION — INSERT YOUR OPENWEATHERMAP API KEY   ║
   ╠═══════════════════════════════════════════════════════╣
   ║  1. Create a free account at https://openweathermap.org
   ║  2. Copy your key from  Profile → "My API keys"
   ║  3. Paste it between the quotes on the API_KEY line below
   ║  (New keys can take up to ~2 hours to activate.)
   ╚═══════════════════════════════════════════════════════╝ */
const CONFIG = {
  API_KEY: "YOUR_API_KEY_HERE",           // <-- PASTE YOUR KEY HERE
  BASE_URL: "https://api.openweathermap.org/data/2.5",
  ICON_URL: "https://openweathermap.org/img/wn",
  DEFAULT_CITY: "London",                 // shown on first load
  MAX_RECENT: 6,
};

const STORAGE = { recent: "skycast_recent", last: "skycast_last", unit: "skycast_unit" };

/* ---------- State ---------- */
const state = {
  unit: "C",
  current: null,   // raw current-weather response
  daily: [],       // processed forecast days (metric)
  lastQuery: null, // { q } or { lat, lon }
  requestId: 0,
};

/* ---------- DOM helpers ---------- */
const $ = (id) => document.getElementById(id);
const els = {
  clockTime: $("clockTime"), clockDate: $("clockDate"),
  menuBtn: $("menuBtn"), nav: $("nav"),
  form: $("searchForm"), input: $("cityInput"), searchBtn: $("searchBtn"), hint: $("searchHint"),
  geoBtn: $("geoBtn"), refreshBtn: $("refreshBtn"),
  recentWrap: $("recentWrap"), recentList: $("recentList"), clearRecent: $("clearRecent"),
  stateBox: $("stateBox"), stateIcon: $("stateIcon"), stateTitle: $("stateTitle"), stateText: $("stateText"), stateAction: $("stateAction"),
  skeleton: $("skeleton"), content: $("weatherContent"),
  city: $("cityName"), country: $("countryBadge"), localTime: $("localTime"),
  temp: $("temp"), tempUnit: $("tempUnit"), condition: $("condition"), heroIcon: $("heroIcon"), updated: $("updatedAt"),
  feels: $("feelsLike"), tmin: $("tempMin"), tmax: $("tempMax"),
  humidity: $("humidity"), wind: $("wind"), pressure: $("pressure"), visibility: $("visibility"),
  sunrise: $("sunrise"), sunset: $("sunset"), uvCard: $("uvCard"), uv: $("uv"),
  forecast: $("forecastGrid"),
};

/* ---------- Utilities ---------- */
const escapeHTML = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const iconUrl = (code, size = "4x") => `${CONFIG.ICON_URL}/${encodeURIComponent(code)}@${size}.png`;

function convertTemp(c) {
  return Math.round(state.unit === "C" ? c : (c * 9) / 5 + 32);
}
const tempText = (c) => `${convertTemp(c)}°`;

function windText(ms) {
  return state.unit === "C" ? `${(ms * 3.6).toFixed(1)} km/h` : `${(ms * 2.23694).toFixed(1)} mph`;
}
function visibilityText(m) {
  if (m == null) return "N/A";
  return state.unit === "C" ? `${(m / 1000).toFixed(1)} km` : `${(m / 1609.344).toFixed(1)} mi`;
}

/** Format a unix time (seconds) as clock time in the city's own timezone (tz = offset seconds). */
function cityTime(unix, tz) {
  const d = new Date((unix + tz) * 1000);
  let h = d.getUTCHours();
  const m = String(d.getUTCMinutes()).padStart(2, "0");
  const ap = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${h}:${m} ${ap}`;
}
function cityDateLong(unix, tz) {
  return new Date((unix + tz) * 1000).toLocaleDateString("en-US", {
    weekday: "long", month: "long", day: "numeric", timeZone: "UTC",
  });
}

/* ---------- Header clock & nav ---------- */
function tickClock() {
  const now = new Date();
  els.clockTime.textContent = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  els.clockDate.textContent = now.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

function initNav() {
  els.menuBtn.addEventListener("click", () => {
    const open = els.nav.classList.toggle("is-open");
    els.menuBtn.setAttribute("aria-expanded", String(open));
  });
  els.nav.querySelectorAll(".nav__link").forEach((link) =>
    link.addEventListener("click", () => {
      els.nav.classList.remove("is-open");
      els.menuBtn.setAttribute("aria-expanded", "false");
      els.nav.querySelectorAll(".nav__link").forEach((l) => l.classList.toggle("is-active", l === link));
    })
  );
}

/* ---------- UI state helpers ---------- */
function showLoading() {
  els.stateBox.hidden = true;
  els.content.hidden = true;
  els.skeleton.hidden = false;
  els.searchBtn.disabled = true;
  els.refreshBtn.classList.add("is-spinning");
}
function hideLoading() {
  els.skeleton.hidden = true;
  els.searchBtn.disabled = false;
  els.refreshBtn.classList.remove("is-spinning");
}
function showState({ icon, title, text, action, onAction }) {
  els.content.hidden = true;
  els.skeleton.hidden = true;
  els.stateBox.hidden = false;
  els.stateIcon.textContent = icon;
  els.stateTitle.textContent = title;
  els.stateText.textContent = text;
  if (action) {
    els.stateAction.hidden = false;
    els.stateAction.textContent = action;
    els.stateAction.onclick = onAction;
  } else {
    els.stateAction.hidden = true;
    els.stateAction.onclick = null;
  }
}
function setHint(msg) {
  els.hint.textContent = msg || "";
  els.input.parentElement.classList.toggle("is-invalid", Boolean(msg));
}

function showEmptyState() {
  showState({
    icon: "🌍",
    title: "Search for a city to begin",
    text: "Type a city name above, or use your current location to see live conditions.",
    action: `Try ${CONFIG.DEFAULT_CITY}`,
    onAction: () => loadWeather({ q: CONFIG.DEFAULT_CITY }),
  });
}

/* ---------- API layer ---------- */
class ApiError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

function buildUrl(endpoint, query) {
  const params = new URLSearchParams({ ...query, units: "metric", appid: CONFIG.API_KEY });
  return `${CONFIG.BASE_URL}/${endpoint}?${params.toString()}`;
}

async function fetchJSON(url) {
  let res;
  try {
    res = await fetch(url);
  } catch (err) {
    throw new ApiError("network", "Network error");
  }
  if (!res.ok) {
    if (res.status === 404) throw new ApiError("notfound", "City not found");
    if (res.status === 401) throw new ApiError("auth", "Invalid API key");
    if (res.status === 429) throw new ApiError("limit", "Rate limit reached");
    throw new ApiError("http", `Server responded with ${res.status}`);
  }
  try {
    return await res.json();
  } catch {
    throw new ApiError("http", "Malformed response");
  }
}

const keyMissing = () => !CONFIG.API_KEY || CONFIG.API_KEY === "YOUR_API_KEY_HERE";

/* ---------- Forecast processing ---------- */
function buildDaily(list, tz, todayKey) {
  const days = new Map();
  list.forEach((item) => {
    const d = new Date((item.dt + tz) * 1000);
    const key = d.toISOString().slice(0, 10);
    if (key === todayKey) return; // "next five days" excludes today
    if (!days.has(key)) days.set(key, { key, date: d, items: [] });
    days.get(key).items.push({ ...item, hour: d.getUTCHours() });
  });

  return [...days.values()].slice(0, 5).map((day) => {
    const max = Math.max(...day.items.map((i) => i.main.temp_max));
    const min = Math.min(...day.items.map((i) => i.main.temp_min));
    // Representative reading: closest to midday
    const rep = day.items.reduce((a, b) => (Math.abs(b.hour - 12) < Math.abs(a.hour - 12) ? b : a));
    // Most frequent condition across the day
    const counts = {};
    day.items.forEach((i) => { const m = i.weather[0].main; counts[m] = (counts[m] || 0) + 1; });
    const topMain = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
    const w = day.items.find((i) => i.weather[0].main === topMain && i.hour >= 9 && i.hour <= 18) ||
              day.items.find((i) => i.weather[0].main === topMain) || rep;
    return {
      date: day.date,
      max, min,
      icon: w.weather[0].icon.replace("n", "d"),
      description: w.weather[0].description,
    };
  });
}

/* ---------- Render ---------- */
function applyTheme(weather) {
  const main = weather.weather[0].main;
  const map = { Clear: "clear", Clouds: "clouds", Rain: "rain", Drizzle: "rain", Thunderstorm: "thunderstorm", Snow: "snow" };
  document.body.dataset.theme = map[main] || "mist";
  document.body.dataset.time = weather.weather[0].icon.endsWith("n") ? "night" : "day";
}

function renderCurrent() {
  const w = state.current;
  if (!w) return;
  const tz = w.timezone;
  const cond = w.weather[0];

  els.city.textContent = w.name || "Unknown location";
  els.country.textContent = w.sys.country || "—";
  els.localTime.textContent = `${cityDateLong(w.dt, tz)} · ${cityTime(w.dt, tz)} local`;
  els.temp.textContent = convertTemp(w.main.temp);
  els.tempUnit.textContent = `°${state.unit}`;
  els.condition.textContent = cond.description;
  els.heroIcon.src = iconUrl(cond.icon);
  els.heroIcon.alt = cond.main;
  els.feels.textContent = tempText(w.main.feels_like);
  els.tmin.textContent = tempText(w.main.temp_min);
  els.tmax.textContent = tempText(w.main.temp_max);
  els.updated.textContent = `Updated ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;

  els.humidity.textContent = `${w.main.humidity}%`;
  els.wind.textContent = windText(w.wind.speed);
  els.pressure.textContent = `${w.main.pressure} hPa`;
  els.visibility.textContent = visibilityText(w.visibility);
  els.sunrise.textContent = cityTime(w.sys.sunrise, tz);
  els.sunset.textContent = cityTime(w.sys.sunset, tz);

  // UV index is not part of the free Current Weather / Forecast APIs, so the card
  // stays hidden unless the response actually contains a value.
  if (typeof w.uvi === "number") {
    els.uv.textContent = w.uvi.toFixed(1);
    els.uvCard.hidden = false;
  } else {
    els.uvCard.hidden = true;
  }

  applyTheme(w);
}

function renderForecast() {
  els.forecast.innerHTML = "";
  state.daily.forEach((d, i) => {
    const card = document.createElement("article");
    card.className = "day card";
    card.style.animationDelay = `${i * 70}ms`;
    const name = d.date.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
    const date = d.date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    card.innerHTML = `
      <p class="day__name">${escapeHTML(name)}</p>
      <p class="day__date">${escapeHTML(date)}</p>
      <img class="day__icon" src="${iconUrl(d.icon, "2x")}" alt="${escapeHTML(d.description)}" width="72" height="72" loading="lazy" />
      <div class="day__temps">
        <span class="day__max" title="Maximum">${tempText(d.max)}</span>
        <span class="day__min" title="Minimum">${tempText(d.min)}</span>
      </div>
      <p class="day__cond">${escapeHTML(d.description)}</p>`;
    els.forecast.appendChild(card);
  });
}

function renderAll() {
  renderCurrent();
  renderForecast();
  els.content.hidden = false;
}

/* ---------- Main loader ---------- */
async function loadWeather(query) {
  if (keyMissing()) {
    showState({
      icon: "🔑",
      title: "API key needed",
      text: "Open script.js and paste your OpenWeatherMap API key into CONFIG.API_KEY, then reload the page.",
    });
    return;
  }

  const id = ++state.requestId;
  state.lastQuery = query;
  setHint("");
  showLoading();

  try {
    const [current, forecast] = await Promise.all([
      fetchJSON(buildUrl("weather", query)),
      fetchJSON(buildUrl("forecast", query)),
    ]);
    if (id !== state.requestId) return; // a newer request superseded this one

    state.current = current;
    const tz = current.timezone;
    const todayKey = new Date((current.dt + tz) * 1000).toISOString().slice(0, 10);
    state.daily = buildDaily(forecast.list, tz, todayKey);

    hideLoading();
    els.stateBox.hidden = true;
    renderAll();
    els.refreshBtn.disabled = false;

    const label = `${current.name}${current.sys.country ? ", " + current.sys.country : ""}`;
    if (current.name) {
      saveRecent(label, current.name);
      try { localStorage.setItem(STORAGE.last, JSON.stringify({ q: `${current.name},${current.sys.country || ""}`.replace(/,$/, "") })); } catch {}
    }
  } catch (err) {
    if (id !== state.requestId) return;
    hideLoading();
    handleError(err, query);
  }
}

function handleError(err, query) {
  const retry = () => loadWeather(query);
  switch (err.kind) {
    case "notfound":
      showState({
        icon: "🔍",
        title: "We couldn't find that city",
        text: "Check the spelling or try adding a country code, for example “Paris, FR”.",
        action: "Try a popular city",
        onAction: () => loadWeather({ q: CONFIG.DEFAULT_CITY }),
      });
      setHint("City not found. Please check the spelling.");
      break;
    case "auth":
      showState({
        icon: "🔑",
        title: "API key problem",
        text: "The weather service rejected the API key. Check it in script.js — new keys can take up to two hours to activate.",
      });
      break;
    case "limit":
      showState({ icon: "⏳", title: "Too many requests", text: "The free API limit was reached. Please wait a minute and try again.", action: "Retry", onAction: retry });
      break;
    case "network":
      showState({ icon: "📡", title: "You appear to be offline", text: "We couldn't reach the weather service. Check your connection and try again.", action: "Retry", onAction: retry });
      break;
    default:
      showState({ icon: "⚠️", title: "Something went wrong", text: "The weather service returned an unexpected response. Please try again shortly.", action: "Retry", onAction: retry });
  }
}

/* ---------- Search ---------- */
function handleSearch(e) {
  e.preventDefault();
  const city = els.input.value.trim().replace(/\s+/g, " ");
  if (!city) {
    setHint("Please enter a city name.");
    els.input.focus();
    return;
  }
  if (!/^[\p{L}\p{M}\s.,'’\-()]+$/u.test(city)) {
    setHint("City names can only contain letters, spaces and basic punctuation.");
    return;
  }
  loadWeather({ q: city });
}

/* ---------- Geolocation ---------- */
function useMyLocation() {
  if (!("geolocation" in navigator)) {
    setHint("Geolocation isn't supported by this browser.");
    return;
  }
  els.geoBtn.disabled = true;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      els.geoBtn.disabled = false;
      loadWeather({ lat: pos.coords.latitude.toFixed(4), lon: pos.coords.longitude.toFixed(4) });
    },
    (err) => {
      els.geoBtn.disabled = false;
      const msg = err.code === err.PERMISSION_DENIED
        ? "Location access was denied. You can still search for a city."
        : "We couldn't determine your location. Try searching for a city instead.";
      setHint(msg);
    },
    { timeout: 10000, maximumAge: 300000 }
  );
}

/* ---------- Recent searches (LocalStorage) ---------- */
function getRecent() {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE.recent));
    return Array.isArray(data) ? data : [];
  } catch { return []; }
}
function saveRecent(label, name) {
  const list = getRecent().filter((r) => r.label.toLowerCase() !== label.toLowerCase());
  list.unshift({ label, q: label });
  try { localStorage.setItem(STORAGE.recent, JSON.stringify(list.slice(0, CONFIG.MAX_RECENT))); } catch {}
  renderRecent();
}
function renderRecent() {
  const list = getRecent();
  els.recentWrap.hidden = list.length === 0;
  els.recentList.innerHTML = "";
  list.forEach((r) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "recent__item";
    b.textContent = r.label;
    b.addEventListener("click", () => { els.input.value = r.label.split(",")[0]; loadWeather({ q: r.q }); });
    els.recentList.appendChild(b);
  });
}

/* ---------- Units ---------- */
function setUnit(unit) {
  state.unit = unit;
  try { localStorage.setItem(STORAGE.unit, unit); } catch {}
  document.querySelectorAll(".unit-toggle__btn").forEach((btn) => {
    const active = btn.dataset.unit === unit;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  if (state.current) renderAll(); // re-render from stored data — no extra API call
}

/* ---------- Init ---------- */
function init() {
  $("year").textContent = new Date().getFullYear();
  tickClock();
  setInterval(tickClock, 1000);
  initNav();

  els.form.addEventListener("submit", handleSearch); // also fires on Enter
  els.input.addEventListener("input", () => setHint(""));
  els.geoBtn.addEventListener("click", useMyLocation);
  els.refreshBtn.addEventListener("click", () => state.lastQuery && loadWeather(state.lastQuery));
  els.clearRecent.addEventListener("click", () => {
    try { localStorage.removeItem(STORAGE.recent); } catch {}
    renderRecent();
  });
  document.querySelectorAll(".unit-toggle__btn").forEach((btn) =>
    btn.addEventListener("click", () => setUnit(btn.dataset.unit))
  );

  let savedUnit = "C";
  try { savedUnit = localStorage.getItem(STORAGE.unit) === "F" ? "F" : "C"; } catch {}
  setUnit(savedUnit);
  renderRecent();

  // First load: last viewed city, otherwise the example city
  let first = { q: CONFIG.DEFAULT_CITY };
  try {
    const last = JSON.parse(localStorage.getItem(STORAGE.last));
    if (last && last.q) first = last;
  } catch {}
  loadWeather(first);
}

document.addEventListener("DOMContentLoaded", init);
