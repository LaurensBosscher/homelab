const $ = (id) => document.getElementById(id);
let LOC = { lat: 47.3983, lon: 8.4478 };
let PUBLIC_VIEW = false;
let srvNow = Math.floor(Date.now() / 1000);
let range = localStorage.getItem("smartHomeRange") || "24h";
let historyFetchedAt = 0;

const RANGES = { "1h": 1, "6h": 6, "24h": 24, "7d": 168, "30d": 720 };
const HISTORY_REFRESH_MS = { "1h": 60000, "6h": 120000, "24h": 300000, "7d": 3600000, "30d": 3600000 };
const COLORS = ["#4fa3ff", "#ffb454", "#5fd38d", "#ff6b81", "#b48cff", "#4dd0e1"];
const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
const WMO_COND = {
  0: "sunny", 1: "sunny", 2: "cloudy", 3: "cloudy", 45: "cloudy", 48: "cloudy",
  51: "light-rain", 53: "light-rain", 55: "light-rain", 56: "light-rain", 57: "light-rain",
  61: "light-rain", 63: "heavy-rain", 65: "heavy-rain", 66: "heavy-rain", 67: "heavy-rain",
  71: "snow", 73: "snow", 75: "snow", 77: "snow", 80: "light-rain", 81: "heavy-rain", 82: "heavy-rain",
  85: "snow", 86: "snow", 95: "storm", 96: "storm", 99: "storm",
};
const COND_LABEL = { sunny: "Sunny", cloudy: "Cloudy", "light-rain": "Light rain", "heavy-rain": "Heavy rain", snow: "Snow", storm: "Storm" };
const TOD_LABEL = { day: "Day", evening: "Evening", night: "Night" };
const EXTREMA_ROWS = [
  { key: "temp_C", label: "Temperature", digits: 1, unit: "°C" },
  { key: "humidity_pct", label: "Humidity", digits: 0, unit: "%" },
  { key: "wind_avg_km_h", label: "Wind speed (avg)", digits: 1, unit: "km/h" },
  { key: "wind_gust_km_h", label: "Wind gust (max)", digits: 1, unit: "km/h", maxOnly: true },
  { key: "rain_rate_mm_h", label: "Rain rate (max)", digits: 1, unit: "mm/h", maxOnly: true },
  { key: "light_lux", label: "Light", digits: 0, unit: "lx", maxOnly: true },
  { key: "uv_index", label: "UV index", digits: 0, unit: "" },
  { key: "dew_point_C", label: "Dew point", digits: 1, unit: "°C" },
];
const EXTREMA_PERIODS = [["day", "Today"], ["wtd", "WTD"], ["mtd", "MTD"], ["ytd", "YTD"]];

const pad = (n) => String(n).padStart(2, "0");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const f1 = (v) => (v == null ? "–" : Number(v).toFixed(1));

function fmtAgo(ts) {
  if (!ts) return "–";
  const s = Math.max(0, srvNow - ts);
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + " min ago";
  if (s < 86400) return Math.floor(s / 3600) + " h ago";
  return Math.floor(s / 86400) + " d ago";
}

function fmtTime(ts, hours) {
  const d = new Date(ts * 1000);
  if (hours <= 24) return pad(d.getHours()) + ":" + pad(d.getMinutes());
  if (hours <= 168) return d.toLocaleDateString("en-GB", { weekday: "short" }) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  return pad(d.getDate()) + "." + pad(d.getMonth() + 1);
}

function fmtExtremeValue(v, row) {
  if (v == null) return "–";
  if (row.key === "light_lux") return Math.round(v).toLocaleString();
  if (row.key === "humidity_pct") return Math.round(v).toString();
  if (row.key === "uv_index") return Number(v).toFixed(0);
  return Number(v).toFixed(row.digits);
}

function weatherIcon(code) {
  const c = Number(code);
  if (!Number.isFinite(c)) return "•";
  const day = c >= 100 ? c - 100 : c;
  if ([1].includes(day)) return "☀️";
  if ([2].includes(day)) return "🌤️";
  if ([3].includes(day)) return "⛅";
  if ([4].includes(day)) return "🌥️";
  if ([5, 35].includes(day)) return "☁️";
  if ([6, 9, 14, 17].includes(day)) return "🌧️";
  if ([7, 10, 15, 18, 21].includes(day)) return "🌨️";
  if ([8, 11, 16, 19, 22].includes(day)) return "❄️";
  if ([12, 13, 23, 24, 25].includes(day)) return "⛈️";
  if ([26].includes(day)) return "💨";
  if ([27, 28, 29, 30, 31, 32, 33, 34].includes(day)) return "🌫️";
  return "☁️";
}

const WARN_LEVEL_LABEL = ["", "Minor", "Moderate", "Significant", "Severe", "Very severe"];

function fmtWarningTs(v) {
  if (v == null) return "";
  const ms = typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
  if (!Number.isFinite(ms)) return "";
  return fmtTime(Math.floor(ms / 1000), 24);
}

function renderWarnings(w) {
  const el = $("warnings");
  if (!el) return;
  const items = w && Array.isArray(w.items) ? w.items : [];
  if (!items.length) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  el.hidden = false;
  el.innerHTML = items.map((it) => {
    const lvl = Math.max(1, Math.min(5, Number(it.level) || 1));
    const levelLabel = WARN_LEVEL_LABEL[lvl] || "Warning";
    const from = it.valid_from != null ? fmtWarningTs(it.valid_from) : "";
    const until = it.valid_until != null ? fmtWarningTs(it.valid_until) : "";
    const valid = [from ? "from " + from : "", until ? "until " + until : ""].filter(Boolean).join(" · ");
    let href = null;
    try {
      const parsed = new URL(it.link);
      if (parsed.protocol === "https:") href = parsed.href;
    } catch { /* ignore invalid link */ }
    const link = href ? ` <a href="${esc(href)}" target="_blank" rel="noopener noreferrer">Details</a>` : "";
    return `<div class="warning level-${lvl}"><b>MeteoSwiss warning · ${esc(it.type_label || "Weather warning")} · Level ${lvl} (${levelLabel})${valid ? " · " + esc(valid) : ""}</b>${esc(it.text || "")}${link}</div>`;
  }).join("");
}

function renderForecast(f) {
  const el = $("forecast");
  if (!el) return;
  const days = f && Array.isArray(f.days) ? f.days : [];
  if (!days.length) {
    el.innerHTML = '<div class="muted">Forecast unavailable</div>';
    return;
  }
  const todayKey = zurichDateKey(srvNow);
  el.innerHTML = days.map((d) => {
    const date = String(d.date || "");
    const label = date === todayKey
      ? "Today"
      : new Date(date + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", timeZone: "Europe/Zurich" });
    const dd = date.length >= 10 ? `${date.slice(8, 10)}.${date.slice(5, 7)}` : "";
    const max = d.temp_max == null ? "–" : Math.round(d.temp_max) + "°";
    const min = d.temp_min == null ? "–" : Math.round(d.temp_min) + "°";
    const rain = d.precipitation == null ? "–" : f1(d.precipitation) + " mm";
    return `<div class="fc-day"><div class="fc-name">${esc(label)}</div><div class="fc-date muted">${esc(dd)}</div><div class="fc-icon" aria-hidden="true">${weatherIcon(d.icon)}</div><div class="fc-temp"><b>${max}</b> <span class="muted">${min}</span></div><div class="fc-rain">${rain}</div></div>`;
  }).join("");
}

function zurichDateKey(ts) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ts * 1000));
  } catch {
    const d = new Date(ts * 1000);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
}

function fmtExtremeTime(ts) {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  let hm;
  try {
    hm = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Zurich", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  } catch {
    hm = pad(d.getHours()) + ":" + pad(d.getMinutes());
  }
  const key = zurichDateKey(ts);
  if (key === zurichDateKey(srvNow)) return hm;
  const p = key.split("-");
  return `${p[2]}.${p[1]} ${hm}`;
}

function renderExtrema(ext) {
  const tbody = document.querySelector("#extrema-table tbody");
  if (!tbody || !ext || !ext.periods) return;
  const meta = $("ext-meta");
  if (meta) meta.textContent = "as of " + fmtExtremeTime(ext.as_of);
  tbody.innerHTML = EXTREMA_ROWS.map((row) => {
    const cells = EXTREMA_PERIODS.map(([p]) => {
      const store = ext.periods?.[p]?.values?.[row.key] || {};
      const min = row.maxOnly ? null : store.min;
      const max = store.max;
      let main = "–";
      if (row.maxOnly) {
        main = max ? `${fmtExtremeValue(max[0], row)} ${row.unit}`.trim() : "–";
      } else if (min && max) {
        main = `${fmtExtremeValue(min[0], row)} – ${fmtExtremeValue(max[0], row)} ${row.unit}`.trim();
      } else if (min) {
        main = `${fmtExtremeValue(min[0], row)} ${row.unit}`.trim();
      } else if (max) {
        main = `${fmtExtremeValue(max[0], row)} ${row.unit}`.trim();
      }
      const bits = [];
      if (min) bits.push(`min ${fmtExtremeValue(min[0], row)} @ ${fmtExtremeTime(min[1])}`);
      if (max) bits.push(`max ${fmtExtremeValue(max[0], row)} @ ${fmtExtremeTime(max[1])}`);
      const title = bits.join(" · ");
      const timeLine = row.maxOnly
        ? (max ? `max @ ${fmtExtremeTime(max[1])}` : "")
        : [min ? `min ${fmtExtremeTime(min[1])}` : "", max ? `max ${fmtExtremeTime(max[1])}` : ""].filter(Boolean).join(" · ");
      return `<td title="${esc(title)}"><div class="cell-main">${main}</div><div class="cell-time">${timeLine}</div></td>`;
    }).join("");
    return `<tr><td>${row.label}</td>${cells}</tr>`;
  }).join("");
}

let sceneKey = ($("scene") && $("scene").dataset.sceneKey) || "";

function parseHM(s) {
  const m = /^([0-9][0-9]):([0-9][0-9])$/.exec(s || "");
  return m ? +m[1] * 60 + +m[2] : null;
}

function zurichMinutes(ts) {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Zurich", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ts * 1000));
    let h = 0, m = 0;
    for (const p of parts) {
      if (p.type === "hour") h = +p.value;
      if (p.type === "minute") m = +p.value;
    }
    return h * 60 + m;
  } catch {
    const d = new Date(ts * 1000);
    return d.getHours() * 60 + d.getMinutes();
  }
}

function sceneTimeOfDay(a, ts) {
  const now = zurichMinutes(ts);
  const rise = parseHM(a && a.sunrise);
  const set = parseHM(a && a.sunset);
  if (rise == null || set == null) {
    if (now >= 7 * 60 && now < 16 * 60) return "day";
    if (now >= 16 * 60 && now < 18 * 60) return "evening";
    return "night";
  }
  if (now >= rise && now < set - 45) return "day";
  if (now >= set - 45 && now < set + 60) return "evening";
  return "night";
}

function sceneCondition(o, a) {
  const code = a && a.weather_code;
  if (code != null && WMO_COND[code]) return WMO_COND[code];
  const rate = o.rain ? o.rain.rate_mm_h || 0 : 0;
  if ((o.wind_gust_km_h || 0) >= 50) return "storm";
  if (o.temp_C != null && o.temp_C <= 1.5 && rate > 0) return "snow";
  if (rate >= 4) return "heavy-rain";
  if (rate > 0) return "light-rain";
  if (o.light_lux != null && o.light_lux >= 10000) return "sunny";
  return "cloudy";
}

function updateScene(o, a) {
  if (!PUBLIC_VIEW || !o) return;
  const cond = sceneCondition(o, a);
  const tod = sceneTimeOfDay(a, srvNow);
  $("scene-cond").textContent = "Zurich · " + COND_LABEL[cond] + " · " + TOD_LABEL[tod];
  const key = cond + "-" + tod;
  if (key === sceneKey) return;
  sceneKey = key;
  $("scene").style.backgroundImage = `url(/backgrounds/${key}.webp)`;
}

function renderSummary(d) {
  srvNow = d.server_now || srvNow;
  const o = d.outdoor;
  const northIndoor = d.indoor_public || [];
  const times = (d.indoor || []).map((r) => r.ts);
  times.push(...northIndoor.map((r) => r.ts));
  if (o) times.push(o.ts);
  latestDataTs = o && o.ts != null ? o.ts : (times.length ? Math.max(...times) : null);
  lastRenderLocal = Date.now();
  $("updated").textContent = times.length ? "Updated " + fmtAgo(Math.max(...times)) : "";
  $("outdoor").style.display = o ? "" : "none";
  $("outdoor-empty").style.display = o ? "none" : "";
  if (o) {
    const dayRange = "Today " + f1(o.day.tmin) + " – " + f1(o.day.tmax) + " °C";
    $("o-temp").textContent = f1(o.temp_C) + " °C";
    if ($("scene-temp")) $("scene-temp").textContent = f1(o.temp_C) + " °C";
    if ($("scene-range")) $("scene-range").textContent = dayRange;
    $("o-feels").textContent = f1(o.feels_like_C) + " °C";
    $("o-feels-sub").textContent = o.feels_like_kind || "";
    $("o-windchill").textContent = o.wind_chill_C == null ? "n/a" : f1(o.wind_chill_C) + " °C";
    $("o-windchill-sub").textContent = o.wind_chill_C == null ? "needs ≤10 °C & wind ≥5 km/h" : "wind chill";
    $("o-heat").textContent = o.heat_index_C == null ? "n/a" : f1(o.heat_index_C) + " °C";
    $("o-heat-sub").textContent = o.heat_index_C == null ? "only ≥ 27 °C" : "heat index";
    $("o-dew").textContent = f1(o.dew_point_C) + " °C";
    $("o-dew-sub").textContent = "";
    $("o-id").textContent = o.id == null ? "" : "· ID " + o.id;
    $("o-hum").textContent = (o.humidity == null ? "–" : o.humidity) + " %";
    $("o-wind").textContent = f1(o.wind_avg_km_h) + " km/h";
    $("o-gust").textContent = "gust " + f1(o.wind_gust_km_h);
    $("o-dir").textContent = o.wind_dir_deg == null ? "–" : Math.round(o.wind_dir_deg) + "° " + COMPASS[Math.round((o.wind_dir_deg % 360) / 22.5) % 16];
    const rn = o.rain || {};
    $("o-rain").textContent = f1(o.day.rain_mm) + " mm";
    $("o-rain-hour").textContent = "24 h " + f1(rn.last_24h_mm) + " · event " + f1(rn.last_event_mm) + " mm";
    $("o-rain-rate").textContent = f1(rn.rate_mm_h) + " mm/h";
    $("o-rain-rate-sub").textContent = "last hour " + f1(o.hour.rain_mm) + " mm" + (o.last_rain_ts ? " · " + fmtAgo(o.last_rain_ts) : "");
    $("o-uv").textContent = o.uvi == null ? "–" : Math.round(o.uvi);
    $("o-lux").textContent = (o.light_lux == null ? "–" : Number(o.light_lux).toLocaleString()) + " lx";
    $("o-power").textContent = o.power_source === "solar" ? "Solar (est.)" : o.power_source === "battery" ? "Battery (est.)" : "–";
    $("o-power-sub").textContent = o.light_lux == null ? "" : "est. from " + Number(o.light_lux).toLocaleString() + " lx";
    $("o-battery").textContent = o.battery_ok === 0 ? "Replace now" : o.battery_ok === 1 ? "OK" : "–";
    let liveSince = "";
    if (o.station_live_ts) {
      const date = new Date(o.station_live_ts * 1000).toLocaleDateString("en-GB", {
        day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Zurich",
      });
      const days = o.station_days == null ? null : Math.floor(o.station_days);
      liveSince = `live since ${date}` + (days == null ? "" : ` · ${days} ${days === 1 ? "day" : "days"}`);
    }
    const be = o.battery_estimate;
    $("o-battery-sub").textContent = o.battery_ok === 0
      ? "station reports low"
      : be
        ? `~${be.remaining_low_days}–${be.remaining_high_days} days left`
        : (liveSince || "–");
    $("o-battery-sub").title = be
      ? `${liveSince} · elapsed ${be.elapsed_days} d · solar ${be.solar_hours} h (${Math.round(be.solar_fraction * 100)}%)`
      : liveSince;
    const hs = o.health || {};
    $("o-health").textContent = hs.age_s == null ? "–" : hs.age_s < 60 ? hs.age_s + " s ago" : Math.round(hs.age_s / 60) + " min ago";
    $("o-health-interval").textContent = (hs.interval_s || 20) + " s";
    $("o-health-missed").textContent = hs.dropped_24h == null ? "–" : String(hs.dropped_24h);
    $("o-health-rssi").textContent = hs.rssi == null ? "–" : Number(hs.rssi).toFixed(1) + " dB";
    $("o-health-snr").textContent = hs.snr == null ? "–" : Number(hs.snr).toFixed(1) + " dB";
    windRose($("g-rose"), o.wind_rose);
  }
  const a = d.astronomy;
  updateScene(o, a);
  if (a) {
    $("a-rise").textContent = a.sunrise || "–";
    $("a-set").textContent = a.sunset || "–";
    $("a-day").textContent = a.daylight_min == null ? "–" : Math.floor(a.daylight_min / 60) + " h " + (a.daylight_min % 60) + " min";
    $("a-uv").textContent = a.uv_index == null ? "–" : Number(a.uv_index).toFixed(1) + (a.uv_index_max == null ? "" : " (max " + Number(a.uv_index_max).toFixed(1) + ")");
    $("a-rad").textContent = a.radiation_w_m2 == null ? "–" : Math.round(a.radiation_w_m2) + " W/m²";
  }
  renderExtrema(d.extrema);
  renderWarnings(d.warnings);
  renderForecast(d.forecast);
  renderIndoor(d.indoor || []);
  renderNorthIndoor(northIndoor);
  updateLiveDot();
}

function renderIndoor(rows) {
  document.querySelector("#indoor tbody").innerHTML = rows.map((r) =>
    `<tr><td>${esc(r.name)}<div class="muted">${esc(r.mac)}, ${esc(r.rssi)} dBm</div></td>
     <td>${f1(r.temp)} °C</td><td>${f1(r.humidity)} %</td>
     <td>${r.battery == null ? "–" : esc(r.battery) + " %"}</td>
     <td class="muted">${fmtAgo(r.ts)}</td>
     <td class="muted">${f1(r.temp_min)} – ${f1(r.temp_max)} °C</td>
     <td class="muted">${f1(r.hum_min)} – ${f1(r.hum_max)} %</td></tr>`).join("");
}

function renderNorthIndoor(rows) {
  const wrap = $("north-indoor-wrap");
  if (!wrap) return;
  const r = (rows || []).find((x) => x && (x.pressure_hpa != null || x.light_lux != null || x.uvi != null));
  if (!r) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  $("ni-pressure").textContent = r.pressure_hpa == null ? "–" : Number(r.pressure_hpa).toFixed(1) + " hPa";
  $("ni-lux").textContent = r.light_lux == null ? "–" : Number(r.light_lux).toLocaleString() + " lx";
  $("ni-uv").textContent = r.uvi == null ? "–" : Number(r.uvi).toFixed(1);
  $("ni-ts").textContent = fmtAgo(r.ts);
}

function niceStep(span, target) {
  const raw = span / target || 1;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return step * mag;
}

function fmtTick(v, step) {
  if (Math.abs(v) >= 1000) return (v / 1000).toFixed(v % 1000 ? 1 : 0) + "k";
  return step < 1 ? v.toFixed(1) : String(Math.round(v));
}

function lineChart(el, series, opt) {
  const W = 420, H = 220, L = 42, R = 8, T = 10, B = 24;
  const pw = W - L - R, ph = H - T - B;
  const t0 = opt.since - opt.bucket, t1 = opt.now + opt.bucket;
  let vmin = Infinity, vmax = -Infinity, any = false;
  for (const s of series) for (const p of s.points) {
    if (p[1] == null) continue;
    any = true;
    if (p[1] < vmin) vmin = p[1];
    if (p[1] > vmax) vmax = p[1];
  }
  if (!any) { el.innerHTML = '<div class="muted" style="padding:1rem 0">No data yet</div>'; return; }
  if (opt.zero) { vmin = 0; vmax = Math.max(vmax, 1); }
  if (vmin === vmax) { const p = Math.abs(vmin) * 0.1 || 1; vmin -= p; vmax += p; }
  if (opt.zero) vmin = 0;
  const step = niceStep(vmax - vmin, 4);
  vmin = Math.floor(vmin / step) * step;
  vmax = Math.ceil(vmax / step) * step;
  const x = (ts) => L + (ts - t0) / (t1 - t0) * pw;
  const y = (v) => T + (1 - (v - vmin) / (vmax - vmin)) * ph;
  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}">`;
  for (let v = vmin; v <= vmax + step * 0.001; v += step) {
    const yy = y(v).toFixed(1);
    svg += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="#2a2a2a"/>`;
    svg += `<text x="${L - 6}" y="${(+yy + 4).toFixed(1)}" text-anchor="end">${fmtTick(v, step)}</text>`;
  }
  const nt = opt.hours <= 24 ? 5 : 4;
  for (let i = 0; i <= nt; i++) {
    const ts = t0 + (t1 - t0) * i / nt, xx = x(ts).toFixed(1);
    svg += `<text x="${xx}" y="${H - 8}" text-anchor="${i === 0 ? "start" : i === nt ? "end" : "middle"}">${fmtTime(ts, opt.hours)}</text>`;
  }
  if (opt.bar) {
    const bw = Math.max(1, pw * opt.bucket / (t1 - t0) - 1);
    for (const s of series) for (const p of s.points) {
      if (p[1] == null || p[1] <= 0) continue;
      const yy = y(p[1]), y0 = y(Math.max(vmin, 0));
      svg += `<rect x="${x(p[0]).toFixed(1)}" y="${yy.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, y0 - yy).toFixed(1)}" fill="${s.color}" opacity="0.85"/>`;
    }
  } else {
    for (const s of series) {
      let path = "", last = null;
      for (const p of s.points) {
        if (p[1] == null) continue;
        const gap = Math.max(4 * opt.bucket, 7200);
        const cmd = last === null || p[0] - last > gap ? "M" : "L";
        path += `${cmd}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)} `;
        last = p[0];
      }
      if (path) svg += `<path d="${path.trim()}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    }
  }
  svg += `<line id="hv-line" y1="${T}" y2="${T + ph}" stroke="#666" stroke-dasharray="3 3" style="display:none"/>`;
  svg += `<rect x="${L}" y="${T}" width="${pw}" height="${ph}" fill="transparent"/>`;
  svg += `</svg><div class="tip"></div>`;
  el.innerHTML = svg;
  const svgEl = el.querySelector("svg"), tip = el.querySelector(".tip"), hline = svgEl.querySelector("#hv-line");
  svgEl.addEventListener("mousemove", (ev) => {
    const rect = svgEl.getBoundingClientRect();
    const sx = (ev.clientX - rect.left) / rect.width * W;
    if (sx < L || sx > W - R) { tip.style.display = "none"; hline.style.display = "none"; return; }
    const ts = t0 + (sx - L) / pw * (t1 - t0);
    let out = `<b>${fmtTime(ts, opt.hours)}</b>`, found = false;
    for (const s of series) {
      let best = null, bd = Infinity;
      for (const p of s.points) {
        if (p[1] == null) continue;
        const dd = Math.abs(p[0] - ts);
        if (dd < bd) { bd = dd; best = p; }
      }
      if (best && bd <= Math.max(opt.bucket * 1.5, 600)) {
        found = true;
        out += `<div><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${s.color};margin-right:4px"></i>${esc(s.name)}: ${best[1].toFixed(opt.digits)}${opt.unit ? " " + opt.unit : ""}</div>`;
      }
    }
    if (!found) { tip.style.display = "none"; hline.style.display = "none"; return; }
    hline.setAttribute("x1", sx.toFixed(1)); hline.setAttribute("x2", sx.toFixed(1)); hline.style.display = "";
    tip.innerHTML = out; tip.style.display = "block";
    const cardW = el.parentElement.clientWidth;
    tip.style.left = Math.min(el.offsetLeft + (ev.clientX - rect.left) + 12, Math.max(0, cardW - tip.offsetWidth - 6)) + "px";
    tip.style.top = el.offsetTop + 4 + "px";
  });
  svgEl.addEventListener("mouseleave", () => { tip.style.display = "none"; hline.style.display = "none"; });
}

function chart(id, series, opt) {
  const lg = $("lg-" + id);
  if (lg) lg.innerHTML = series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join("");
  lineChart($("g-" + id), series, opt);
}

function renderCharts(h) {
  const o = h.outdoor || [];
  const base = { hours: h.hours, since: h.since, now: h.now, bucket: h.bucket };
  const indoor = (key) => Object.keys(h.indoor || {}).map((name, i) => ({
    name, color: COLORS[(i + 1) % COLORS.length],
    points: h.indoor[name].map((p) => [p.ts, p[key]]),
  }));
  const hiPts = o.map((p) => [p.ts, p.heat_index ?? null]);
  const tempSeries = [
    { name: "Outdoor", color: COLORS[0], points: o.map((p) => [p.ts, p.temp]) },
    { name: "Feels like", color: COLORS[4], points: o.map((p) => [p.ts, p.feels_like ?? null]) },
    { name: "Dew point", color: COLORS[5], points: o.map((p) => [p.ts, p.dew_point ?? null]) },
  ];
  if (hiPts.some((p) => p[1] != null)) tempSeries.push({ name: "Heat index", color: COLORS[3], points: hiPts });
  chart("temp", [...tempSeries, ...indoor("temp")], { ...base, unit: "°C", digits: 1 });
  chart("hum", [{ name: "Outdoor", color: COLORS[0], points: o.map((p) => [p.ts, p.humidity]) }, ...indoor("humidity")], { ...base, unit: "%", digits: 0 });
  chart("wind", [
    { name: "Gust", color: COLORS[1], points: o.map((p) => [p.ts, p.wind_gust]) },
    { name: "Avg", color: COLORS[0], points: o.map((p) => [p.ts, p.wind_avg]) },
  ], { ...base, unit: "km/h", digits: 1, zero: true });
  chart("rain", [{ name: "Rain rate", color: COLORS[0], points: o.map((p) => [p.ts, p.rain == null ? null : p.rain * 3600 / h.bucket]) }], { ...base, unit: "mm/h", digits: 2, zero: true, bar: true });
  let rainAcc = 0;
  const rainAccPts = o.map((p) => {
    rainAcc += Number(p.rain) || 0;
    return [p.ts, rainAcc];
  });
  chart("rainacc", [{ name: "Accumulated", color: COLORS[0], points: rainAccPts }], { ...base, unit: "mm", digits: 2, zero: true });
  chart("lux", [{ name: "Light", color: COLORS[1], points: o.map((p) => [p.ts, p.lux]) }], { ...base, unit: "lx", digits: 0, zero: true });
}

function windRose(el, rose) {
  if (!rose) return;
  const counts = rose.map((s) => s.reduce((a, b) => a + b, 0));
  const maxc = Math.max(...counts);
  if (!maxc) { el.innerHTML = '<div class="muted" style="padding:1rem 0">No wind data yet</div>'; return; }
  const W = 320, H = 320, cx = W / 2, cy = H / 2, R = 118;
  const colors = ["#6aa9ff", "#5fd38d", "#ffb454", "#ff6b81"];
  const scale = R / maxc;
  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}">`;
  for (const f of [0.25, 0.5, 0.75, 1]) {
    const rr = R * f;
    svg += `<circle cx="${cx}" cy="${cy}" r="${rr.toFixed(1)}" fill="none" stroke="#2a2a2a"/>`;
    svg += `<text x="${cx + 2}" y="${(cy - rr + 11).toFixed(1)}">${Math.round(f * maxc)}</text>`;
  }
  for (let i = 0; i < 16; i++) {
    const a = i * 22.5 * Math.PI / 180, half = 11.25 * Math.PI / 180;
    const a1 = a - half, a2 = a + half;
    const pt = (r, ang) => `${(cx + r * Math.sin(ang)).toFixed(1)} ${(cy - r * Math.cos(ang)).toFixed(1)}`;
    let r0 = 0;
    for (let k = 0; k < 4; k++) {
      const c = rose[i][k];
      if (!c) continue;
      const r1 = r0 + c * scale;
      const d = `M ${pt(r0 || 0.01, a1)} L ${pt(r1, a1)} A ${r1.toFixed(1)} ${r1.toFixed(1)} 0 0 1 ${pt(r1, a2)} L ${pt(r0 || 0.01, a2)} A ${(r0 || 0.01).toFixed(1)} ${(r0 || 0.01).toFixed(1)} 0 0 0 ${pt(r0 || 0.01, a1)} Z`;
      svg += `<path d="${d}" fill="${colors[k]}" opacity="0.9"/>`;
      r0 = r1;
    }
  }
  [["N", 0], ["E", 90], ["S", 180], ["W", 270]].forEach(([t, deg]) => {
    const a = deg * Math.PI / 180;
    svg += `<text x="${(cx + (R + 18) * Math.sin(a)).toFixed(1)}" y="${(cy - (R + 18) * Math.cos(a) + 4).toFixed(1)}" text-anchor="middle" style="fill:#bbb">${t}</text>`;
  });
  svg += `</svg>`;
  el.innerHTML = `<div class="legend">${["0–2", "2–5", "5–10", "10+ km/h"].map((t, k) => `<span><i style="background:${colors[k]}"></i>${t}</span>`).join("")}</div>` + svg;
}

function initRadar() {
  const el = $("radar");
  if (!window.L) { el.innerHTML = '<div class="muted" style="padding:1rem">Map failed to load</div>'; return; }
  const map = L.map("radar", { minZoom: 5, maxZoom: 7, scrollWheelZoom: false }).setView([LOC.lat, LOC.lon], 6);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 7, maxNativeZoom: 7, className: "basemap", attribution: "&copy; OpenStreetMap contributors" }).addTo(map);
  L.circleMarker([LOC.lat, LOC.lon], { radius: 5, color: "#fff", weight: 1.5, fillColor: "#4fa3ff", fillOpacity: 1 }).addTo(map).bindTooltip("Weather station");
  const slider = $("radar-slider"), timeEl = $("radar-time"), btn = $("radar-play");
  let frames = [], layers = new Map(), current = new Set(), visible = null, wanted = null;
  let idx = 0, playing = true, timer = null, loading = false, host = "";
  const fmtRadar = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  function removeLayer(key) {
    const rec = layers.get(key);
    if (!rec) return;
    rec.layer.remove();
    layers.delete(key);
    if (visible === key) visible = null;
  }
  function pruneLayers() {
    for (const k of [...layers.keys()]) if (!current.has(k) && k !== visible) removeLayer(k);
  }
  function reveal(key) {
    const rec = layers.get(key);
    if (!rec || !rec.loaded) return;
    for (const [k, r] of layers) if (k !== key) r.layer.setOpacity(0);
    rec.layer.setOpacity(0.65);
    visible = key;
    pruneLayers();
  }
  function ensureLayer(f) {
    let rec = layers.get(f.path);
    if (!rec) {
      const layer = L.tileLayer(`${host}${f.path}/256/{z}/{x}/{y}/2/1_1.png`, { tileSize: 256, opacity: 0, maxNativeZoom: 7, maxZoom: 7, zIndex: 10 });
      rec = { layer, loaded: false };
      layer.on("load", () => {
        rec.loaded = true;
        if (wanted === f.path) reveal(f.path);
      });
      layer.addTo(map);
      layers.set(f.path, rec);
    }
    return rec;
  }
  function select(i) {
    if (!frames.length) return;
    idx = Math.max(0, Math.min(i, frames.length - 1));
    const f = frames[idx];
    wanted = f.path;
    slider.value = idx;
    timeEl.textContent = fmtRadar(f.time);
    const rec = ensureLayer(f);
    if (rec.loaded) reveal(f.path);
  }
  function setPlaying(p) { playing = p; btn.textContent = p ? "❚❚" : "▶"; }
  btn.onclick = () => setPlaying(!playing);
  slider.oninput = (e) => { setPlaying(false); select(+e.target.value); };
  function load() {
    if (loading) return;
    loading = true;
    fetch("https://api.rainviewer.com/public/weather-maps.json").then((r) => r.json()).then((j) => {
      if (!j.radar || !j.radar.past || !j.radar.past.length) throw new Error("no frames");
      const prevTime = frames[idx] ? frames[idx].time : null;
      const wasPlaying = playing;
      if (j.host !== host) {
        for (const k of [...layers.keys()]) removeLayer(k);
        host = j.host;
        visible = null;
      }
      frames = j.radar.past;
      current = new Set(frames.map((f) => f.path));
      for (const f of frames) ensureLayer(f);
      pruneLayers();
      slider.max = frames.length - 1;
      if (!wasPlaying && prevTime !== null) {
        let target = frames.length - 1, bd = Infinity;
        frames.forEach((f, i) => { const dd = Math.abs(f.time - prevTime); if (dd < bd) { bd = dd; target = i; } });
        select(target);
      } else {
        select(frames.length - 1);
      }
    }).catch(() => { if (!layers.size) timeEl.textContent = "Radar unavailable"; })
      .finally(() => { loading = false; });
  }
  if (!timer) timer = setInterval(() => { if (!document.hidden && playing && frames.length) select((idx + 1) % frames.length); }, 700);
  load();
  setInterval(load, 300000);
}

let radarLoading = false;
function loadLeaflet() {
  if (window.L) { initRadar(); return; }
  if (radarLoading) return;
  radarLoading = true;
  const script = document.createElement("script");
  script.src = "/vendor/leaflet/leaflet.js";
  const loadScript = () => {
    script.onload = () => initRadar();
    script.onerror = () => { radarLoading = false; $("radar").innerHTML = '<div class="muted" style="padding:1rem">Map failed to load</div>'; };
    document.head.appendChild(script);
  };
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = "/vendor/leaflet/leaflet.css";
  css.onload = loadScript;
  css.onerror = loadScript;
  document.head.appendChild(css);
}

function setupRadarLazy() {
  const el = $("radar");
  if (!el) return;
  if (!("IntersectionObserver" in window)) { loadLeaflet(); return; }
  const io = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) { io.disconnect(); loadLeaflet(); }
  }, { rootMargin: "300px 0px" });
  io.observe(el);
}

function fetchSummary() {
  fetch("/api/summary").then((r) => r.json()).then(renderSummary).catch(() => {});
}

function fetchHistory() {
  historyFetchedAt = Date.now();
  const hours = RANGES[range];
  fetch("/api/history?hours=" + hours).then((r) => r.json()).then((h) => { h.hours = hours; renderCharts(h); }).catch(() => {});
}

let ws = null;
let wsOpen = false;
let wsRetry = 0;
let pollTimer = null;
let latestDataTs = null;
let lastRenderLocal = 0;

function updateLiveDot() {
  const dot = $("live-dot");
  if (!dot) return;
  const age = latestDataTs == null ? Infinity : Math.max(0, (srvNow - latestDataTs) + (Date.now() - lastRenderLocal) / 1000);
  const live = wsOpen && age <= 60;
  dot.classList.toggle("live", live);
  dot.classList.toggle("down", !live);
  if (live) dot.title = "Live · last update " + Math.round(age) + " s ago";
  else if (!wsOpen) dot.title = "Offline · WebSocket disconnected";
  else dot.title = latestDataTs == null ? "Offline · no update received" : "Offline · no update for " + Math.round(age) + " s";
}

function startPollFallback() {
  if (!pollTimer) {
    fetchSummary();
    pollTimer = setInterval(fetchSummary, 30000);
  }
}

function connectWS() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  try {
    ws = new WebSocket(`${proto}//${location.host}/ws`);
  } catch {
    startPollFallback();
    return;
  }
  ws.onopen = () => {
    wsOpen = true;
    wsRetry = 0;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    updateLiveDot();
  };
  ws.onmessage = (ev) => {
    let d;
    try { d = JSON.parse(ev.data); } catch { return; }
    if (d.type === "snapshot" || d.type === "live") {
      renderSummary(d);
      if (Date.now() - historyFetchedAt >= (HISTORY_REFRESH_MS[range] || 300000)) fetchHistory();
    }
  };
  ws.onerror = () => {
    try { ws.close(); } catch { /* ignore */ }
  };
  ws.onclose = () => {
    wsOpen = false;
    updateLiveDot();
    startPollFallback();
    const delay = Math.min(30000, 1000 * Math.pow(2, wsRetry++));
    setTimeout(connectWS, delay);
  };
}

function setupRangeButtons() {
  document.querySelectorAll(".range button").forEach((b) => {
    b.classList.toggle("active", b.dataset.r === range);
    b.onclick = () => {
      range = b.dataset.r;
      localStorage.setItem("smartHomeRange", range);
      document.querySelectorAll(".range button").forEach((x) => x.classList.toggle("active", x === b));
      fetchHistory();
    };
  });
}

async function boot() {
  try {
    const cfg = await fetch("/api/config").then((r) => r.json());
    PUBLIC_VIEW = !!cfg.public;
    if (cfg.lat != null && cfg.lon != null) LOC = { lat: cfg.lat, lon: cfg.lon };
  } catch {
    PUBLIC_VIEW = location.hostname === "weather.bosscher.ch";
  }
  if (PUBLIC_VIEW) {
    document.title = "Weather · Schlieren";
    $("page-title").textContent = "Weather";
    $("scene").style.display = "block";
    $("indoor-wrap").style.display = "none";
    $("indoor-foot").textContent = "";
    if ($("o-hero")) $("o-hero").style.display = "none";
  } else {
    document.title = "Smart Home";
    $("page-title").textContent = "Smart Home";
    $("indoor-wrap").style.display = "";
    if ($("o-hero")) $("o-hero").style.display = "";
  }
  setupRangeButtons();
  fetchHistory();
  setupRadarLazy();
  connectWS();
  setInterval(() => {
    if (Date.now() - historyFetchedAt >= (HISTORY_REFRESH_MS[range] || 300000)) fetchHistory();
  }, 30000);
  setInterval(updateLiveDot, 1000);
}

boot();
