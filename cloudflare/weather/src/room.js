import {
  BATTERY_ONLY_DAYS,
  PACKET_INTERVAL_S,
  RAIN_EVENT_GAP_S,
  SOLAR_FUTURE_CAP,
  TZ,
  dewPoint,
  feelsLike,
  heatIndex,
  jsonResponse,
  parseIsoSeconds,
  periodStarts,
  round,
  windChill,
} from "./util.js";
import {
  awekasUploadDue,
  pwsUploadDue,
  uploadAwekas,
  uploadWeathercloud,
  uploadWunderground,
  weathercloudUploadDue,
} from "./uploaders.js";

const ALARM_INTERVAL_MS = 60_000;
const ASTRO_REFRESH_S = 1800;
const FETCH_TIMEOUT_MS = 5000;
const HIST_RES = { 1: 60, 6: 60, 24: 300, 168: 3600, 720: 3600 };
const RESOLUTIONS = [
  { res: 60, maxAge: 8 * 3600 },
  { res: 300, maxAge: 27 * 3600 },
  { res: 3600, maxAge: 32 * 86400 },
];
const BUCKET_COLUMNS = `res, ts, mac, n,
  temp_n, temp_sum, hum_n, hum_sum, wind_n, wind_avg_sum, wind_gust_max,
  rain_n, rain_sum, lux_n, lux_sum, uvi_n, uvi_max, dir_n, sin_sum, cos_sum`;
const PERIODS = ["day", "wtd", "mtd", "ytd"];
const WARN_TYPE_LABELS = {
  1: "Thunderstorm",
  2: "Rain",
  3: "Snow",
  4: "Wind",
  5: "Ground frost",
  10: "Forest fire",
  11: "Flood",
};
const EXTREMA_METRICS = [
  "temp_C",
  "humidity_pct",
  "wind_avg_km_h",
  "wind_gust_km_h",
  "rain_rate_mm_h",
  "light_lux",
  "uv_index",
  "dew_point_C",
];

function freshPeriod(key, start) {
  return { key, start, values: {} };
}

function newState() {
  return {
    stationLiveTs: null,
    solarSamplesTotal: 0,
    liveCursor: 0,
    singlePathVersion: 0,
    rainExtremaVersion: 0,
    lastArchiveDay: null,
    periods: {},
    outdoor: {
      latest: null,
      day: {
        key: null,
        tmin: null,
        tmax: null,
        hmin: null,
        hmax: null,
        rain_mm: 0,
        gust_max: null,
      },
      rainTips: [],
      packetTimes: [],
      windSamples: [],
      gustSamples: [],
      low_battery_packets: 0,
    },
    indoor: {},
    astro: null,
    astroFailedTs: 0,
    forecast: null,
    forecastFailedTs: 0,
    warnings: null,
    warningsFailedTs: 0,
  };
}

function ensurePeriods(state, now) {
  const current = periodStarts(now);
  state.periods ||= {};
  for (const key of PERIODS) {
    const cur = current[key];
    if (!state.periods[key] || state.periods[key].key !== cur.key) {
      state.periods[key] = freshPeriod(cur.key, cur.start);
    } else {
      state.periods[key].start = cur.start;
    }
  }
  if (state.outdoor.day.key !== current.day.key) {
    state.outdoor.day = {
      key: current.day.key,
      tmin: null,
      tmax: null,
      hmin: null,
      hmax: null,
      rain_mm: 0,
      gust_max: null,
    };
  }
  return current;
}

function pruneState(state, now) {
  const out = state.outdoor;
  const active = (ts, age) => typeof ts === "number" && ts >= now - age;
  out.packetTimes = out.packetTimes.filter((ts) => active(ts, 86400));
  out.windSamples = out.windSamples.filter((s) => active(s[0], 86400));
  out.gustSamples = out.gustSamples.filter((s) => active(s[0], 3600));
  out.rainTips = out.rainTips.filter((s) => active(s[0], 30 * 86400));
  for (const [mac, row] of Object.entries(state.indoor || {})) {
    row.samples = (row.samples || []).filter((s) => active(s[0], 86400));
    if (!row.samples.length && !row.ts) delete state.indoor[mac];
  }
}

function applyExtrema(state, data, ts, starts, rainRate) {
  const values = {
    temp_C: data.temp_C,
    humidity_pct: data.humidity,
    wind_avg_km_h: data.wind_avg_km_h,
    wind_gust_km_h: data.wind_gust_km_h,
    rain_rate_mm_h: rainRate,
    light_lux: data.light_lux,
    uv_index: data.uvi,
    dew_point_C: data.dew_point_C ?? dewPoint(data.temp_C, data.humidity),
  };
  for (const metric of EXTREMA_METRICS) {
    const v = values[metric];
    if (v == null || !Number.isFinite(Number(v))) continue;
    const num = Number(v);
    for (const p of PERIODS) {
      if (ts < starts[p].start) continue;
      const store = (state.periods[p].values[metric] ||= {});
      if (metric !== "wind_gust_km_h" && metric !== "light_lux") {
        if (!store.min || num < store.min[0]) store.min = [num, ts];
      }
      if (!store.max || num > store.max[0]) store.max = [num, ts];
    }
  }
}

function applyIndoorEvent(state, event, now) {
  const d = event.data;
  const mac = String(d.mac || "unknown").toUpperCase();
  const ts = event.observed_at;
  const row = (state.indoor[mac] ||= { mac, name: d.name || mac, samples: [] });
  if (d.name) row.name = d.name;
  if (d.temp_C != null || d.temp != null) row.temp_C = d.temp_C ?? d.temp;
  if (d.humidity != null) row.humidity = d.humidity;
  if (d.battery != null) row.battery = d.battery;
  if (d.rssi != null) row.rssi = d.rssi;
  if (d.pressure_hpa != null) row.pressure_hpa = d.pressure_hpa;
  if (d.light_lux != null) row.light_lux = d.light_lux;
  if (d.uvi != null) row.uvi = d.uvi;
  row.ts = ts;
  if (row.temp_C != null || row.humidity != null) {
    row.samples.push([ts, row.temp_C ?? null, row.humidity ?? null]);
  }
  row.samples = row.samples.filter((s) => s[0] >= now - 86400);
}

function applyOutdoorEvent(state, event, starts, now, solarMinLux) {
  const d = event.data;
  const ts = event.observed_at;
  const out = state.outdoor;
  if (!out.latest || ts >= out.latest.ts) {
    out.latest = {
      ts,
      id: d.id ?? null,
      temp_C: d.temp_C ?? null,
      humidity: d.humidity ?? null,
      wind_avg_km_h: d.wind_avg_km_h ?? null,
      wind_gust_km_h: d.wind_gust_km_h ?? null,
      wind_dir_deg: d.wind_dir_deg ?? null,
      rain_mm: d.rain_mm ?? null,
      rain_delta: d.rain_delta ?? 0,
      uvi: d.uvi ?? null,
      light_lux: d.light_lux ?? null,
      battery_ok: d.battery_ok ?? null,
      rssi: d.rssi ?? null,
      snr: d.snr ?? null,
    };
  }
  if (ts >= starts.day.start) {
    const day = out.day;
    if (d.temp_C != null) {
      day.tmin = day.tmin == null ? d.temp_C : Math.min(day.tmin, d.temp_C);
      day.tmax = day.tmax == null ? d.temp_C : Math.max(day.tmax, d.temp_C);
    }
    if (d.humidity != null) {
      day.hmin = day.hmin == null ? d.humidity : Math.min(day.hmin, d.humidity);
      day.hmax = day.hmax == null ? d.humidity : Math.max(day.hmax, d.humidity);
    }
    if (d.rain_delta != null) day.rain_mm += d.rain_delta;
    if (d.wind_gust_km_h != null) {
      day.gust_max = day.gust_max == null ? d.wind_gust_km_h : Math.max(day.gust_max, d.wind_gust_km_h);
    }
  }
  let rate10 = Number(d.rain_delta) > 0 ? Number(d.rain_delta) : 0;
  for (const [t, delta] of out.rainTips) {
    if (t <= ts && t >= ts - 600) rate10 += delta;
  }
  const rainRate = round((rate10 * 3600) / 600, 2);
  applyExtrema(state, d, ts, starts, rainRate);
  if (d.rain_delta > 0) out.rainTips.push([ts, d.rain_delta]);
  out.packetTimes.push(ts);
  if (d.wind_dir_deg != null) {
    const wd = ((Number(d.wind_dir_deg) % 360) + 360) % 360;
    const sector = Math.floor((wd + 11.25) / 22.5) % 16;
    const sp = Number(d.wind_avg_km_h) || 0;
    const cls = sp < 2 ? 0 : sp < 5 ? 1 : sp < 10 ? 2 : 3;
    out.windSamples.push([ts, sector, cls]);
  }
  if (d.wind_gust_km_h != null) out.gustSamples.push([ts, Number(d.wind_gust_km_h)]);
  if (d.battery_ok === 0) out.low_battery_packets = (out.low_battery_packets || 0) + 1;
  else if (d.battery_ok === 1) out.low_battery_packets = 0;
  const lux = Number(d.light_lux);
  if (
    d.light_lux != null &&
    Number.isFinite(lux) &&
    lux >= solarMinLux &&
    (!state.stationLiveTs || ts >= state.stationLiveTs)
  ) {
    state.solarSamplesTotal = (state.solarSamplesTotal || 0) + 1;
  }
}

function batteryEstimate(state, now, solarMinLux) {
  const liveTs = state.stationLiveTs;
  if (!liveTs) return null;
  const elapsedS = Math.max(now - liveTs, 60);
  const solarS = Math.min(elapsedS, (state.solarSamplesTotal || 0) * PACKET_INTERVAL_S);
  const solarFraction = solarS / elapsedS;
  const elapsedDays = elapsedS / 86400;
  const batteryDaysUsed = Math.max(0, (elapsedS - solarS) / 86400);
  const futureSolar = Math.min(Math.max(solarFraction, 0), SOLAR_FUTURE_CAP);
  const remainingLow = Math.max(0, BATTERY_ONLY_DAYS[0] - batteryDaysUsed);
  const remainingHigh = Math.max(0, BATTERY_ONLY_DAYS[1] - batteryDaysUsed);
  return {
    elapsed_days: round(elapsedDays, 2),
    solar_hours: round(solarS / 3600, 2),
    solar_fraction: round(solarFraction, 4),
    battery_days_used: round(batteryDaysUsed, 2),
    remaining_low_days: Math.round(remainingLow / (1 - futureSolar)),
    remaining_high_days: Math.round(remainingHigh / (1 - futureSolar)),
    total_low_days: Math.round(BATTERY_ONLY_DAYS[0] / (1 - futureSolar)),
    total_high_days: Math.round(BATTERY_ONLY_DAYS[1] / (1 - futureSolar)),
    solar_min_lux: solarMinLux,
    solar_samples: state.solarSamplesTotal || 0,
  };
}

function rainSummary(state, now) {
  const tips = state.outdoor.rainTips;
  let rate10 = 0;
  let sum24 = 0;
  for (const [ts, delta] of tips) {
    if (ts >= now - 600) rate10 += delta;
    if (ts >= now - 86400) sum24 += delta;
  }
  const sorted = [...tips].sort((a, b) => b[0] - a[0]);
  let eventMm = 0;
  let eventStart = null;
  let eventEnd = null;
  let prevTs = null;
  for (const [ts, delta] of sorted) {
    if (prevTs != null && prevTs - ts > RAIN_EVENT_GAP_S) break;
    eventMm += delta || 0;
    prevTs = ts;
    eventEnd ??= ts;
    eventStart = ts;
  }
  let lastRainTs = null;
  for (const [ts] of tips) if (lastRainTs == null || ts > lastRainTs) lastRainTs = ts;
  return {
    rate_mm_h: round((rate10 * 3600) / 600, 2),
    last_24h_mm: round(sum24, 2),
    last_event_mm: round(eventMm, 2),
    last_event_start_ts: eventStart,
    last_event_end_ts: eventEnd,
    last_rain_ts: lastRainTs,
  };
}

function buildIndoorPublicRows(state, now) {
  const rows = [];
  for (const row of Object.values(state.indoor || {})) {
    if (row.pressure_hpa == null && row.light_lux == null && row.uvi == null) continue;
    rows.push({
      name: row.name || row.mac,
      pressure_hpa: row.pressure_hpa ?? null,
      light_lux: row.light_lux ?? null,
      uvi: row.uvi ?? null,
      ts: row.ts ?? null,
    });
  }
  rows.sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));
  return rows;
}

function buildIndoorRows(state, now) {
  const rows = [];
  for (const row of Object.values(state.indoor || {})) {
    const samples = (row.samples || []).filter((s) => s[0] >= now - 86400);
    const temps = samples.map((s) => s[1]).filter((v) => v != null);
    const hums = samples.map((s) => s[2]).filter((v) => v != null);
    rows.push({
      mac: row.mac,
      name: row.name || row.mac,
      temp: row.temp_C ?? null,
      humidity: row.humidity ?? null,
      battery: row.battery ?? null,
      rssi: row.rssi ?? null,
      pressure_hpa: row.pressure_hpa ?? null,
      light_lux: row.light_lux ?? null,
      uvi: row.uvi ?? null,
      ts: row.ts ?? null,
      temp_min: temps.length ? Math.min(...temps) : null,
      temp_max: temps.length ? Math.max(...temps) : null,
      hum_min: hums.length ? Math.min(...hums) : null,
      hum_max: hums.length ? Math.max(...hums) : null,
    });
  }
  rows.sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));
  return rows;
}

function buildExtrema(state, now) {
  const periods = {};
  for (const p of PERIODS) {
    const src = state.periods[p] || { key: "", start: now, values: {} };
    periods[p] = {
      key: src.key,
      start: src.start,
      values: src.values,
    };
  }
  return { tz: TZ, as_of: now, periods };
}

export class RoomDO {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.isPublic = ctx.id.name === "public";
    this.sql = ctx.storage.sql;
    this.state = null;
    this.sql.exec("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS buckets2 (
        res INTEGER NOT NULL,
        ts INTEGER NOT NULL,
        mac TEXT NOT NULL,
        n INTEGER NOT NULL DEFAULT 0,
        temp_n INTEGER NOT NULL DEFAULT 0,
        temp_sum REAL NOT NULL DEFAULT 0,
        hum_n INTEGER NOT NULL DEFAULT 0,
        hum_sum REAL NOT NULL DEFAULT 0,
        wind_n INTEGER NOT NULL DEFAULT 0,
        wind_avg_sum REAL NOT NULL DEFAULT 0,
        wind_gust_max REAL,
        rain_n INTEGER NOT NULL DEFAULT 0,
        rain_sum REAL NOT NULL DEFAULT 0,
        lux_n INTEGER NOT NULL DEFAULT 0,
        lux_sum REAL NOT NULL DEFAULT 0,
        uvi_n INTEGER NOT NULL DEFAULT 0,
        uvi_max REAL,
        dir_n INTEGER NOT NULL DEFAULT 0,
        sin_sum REAL NOT NULL DEFAULT 0,
        cos_sum REAL NOT NULL DEFAULT 0,
        PRIMARY KEY (res, ts, mac)
      )`
    );
    this.ready = ctx.blockConcurrencyWhile(async () => {
      await this.initialize();
    });
  }

  async initialize() {
    let state = this.loadState();
    if (!state) {
      state = newState();
      this.saveState(state);
    }
    if (!state.stationLiveTs) state.stationLiveTs = parseIsoSeconds(this.env.STATION_LIVE_TS);
    if ((state.archiveVersion || 0) < 2) {
      state.lastArchiveDay = null;
      state.archiveVersion = 2;
    }
    this.state = state;
    this.migrateBuckets();
    const now = Math.floor(Date.now() / 1000);
    await this.catchUpOldBacklog(state, now);
    const starts = ensurePeriods(state, now);
    await this.ensureRainExtrema(state, starts);
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null) await this.ctx.storage.setAlarm(Date.now() + ALARM_INTERVAL_MS);
  }

  migrateBuckets() {
    const done = this.sql.exec("SELECT v FROM kv WHERE k = 'buckets_v2_migrated'").toArray();
    if (done.length) return;
    const hasOld = this.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'buckets'")
      .toArray();
    this.ctx.storage.transactionSync(() => {
      if (hasOld.length) {
        this.sql.exec(
          `INSERT OR IGNORE INTO buckets2
             (res, ts, mac, n, temp_n, temp_sum, hum_n, hum_sum, wind_n, wind_avg_sum,
              wind_gust_max, rain_n, rain_sum, lux_n, lux_sum, uvi_n, uvi_max, dir_n, sin_sum, cos_sum)
           SELECT res, ts, mac, n, n, temp_sum, n, hum_sum, n, wind_avg_sum,
                  wind_gust_max, n, rain_sum, n, lux_sum,
                  CASE WHEN uvi_max IS NULL THEN 0 ELSE n END, uvi_max, n, sin_sum, cos_sum
           FROM buckets WHERE res IN (60, 300, 3600)`
        );
        this.sql.exec("DROP TABLE buckets");
      }
      this.sql.exec("INSERT OR REPLACE INTO kv (k, v) VALUES ('buckets_v2_migrated', '1')");
    });
  }

  loadState() {
    const rows = this.sql.exec("SELECT v FROM kv WHERE k = 'state'").toArray();
    if (!rows.length) return null;
    try {
      return JSON.parse(rows[0].v);
    } catch {
      return null;
    }
  }

  saveState(state) {
    this.sql.exec(
      "INSERT INTO kv (k, v) VALUES ('state', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
      JSON.stringify(state)
    );
  }

  async ensureAstronomy(state, now) {
    if (state.astro && now - state.astro.updated_ts < ASTRO_REFRESH_S) return false;
    if (state.astroFailedTs && now - state.astroFailedTs < 300) return false;
    const env = this.env;
    // Sunrise/sunset and UV are city-level; use one public location for both views.
    const lat = env.PUBLIC_LOCATION_LAT;
    const lon = env.PUBLIC_LOCATION_LON;
    const url =
      "https://api.open-meteo.com/v1/forecast" +
      `?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}` +
      "&current=uv_index,shortwave_radiation,weather_code" +
      "&daily=sunrise,sunset,daylight_duration,uv_index_max" +
      "&timezone=Europe%2FZurich&forecast_days=1";
    try {
      const resp = await fetch(url, {
        headers: { "user-agent": "bosscher-weather-worker" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!resp.ok) throw new Error(`open-meteo ${resp.status}`);
      const j = await resp.json();
      const cur = j.current || {};
      const daily = j.daily || {};
      const first = (k) => (Array.isArray(daily[k]) ? daily[k][0] ?? null : null);
      const hhm = (v) => {
        if (!v) return null;
        const m = /T(\d\d:\d\d)/.exec(String(v));
        return m ? m[1] : String(v).slice(0, 5);
      };
      const daylight = first("daylight_duration");
      state.astro = {
        sunrise: hhm(first("sunrise")),
        sunset: hhm(first("sunset")),
        daylight_min: daylight == null ? null : Math.round(daylight / 60),
        uv_index: cur.uv_index ?? null,
        uv_index_max: first("uv_index_max"),
        radiation_w_m2: cur.shortwave_radiation ?? null,
        weather_code: cur.weather_code ?? null,
        updated_ts: now,
      };
      state.astroFailedTs = 0;
      return true;
    } catch (err) {
      console.error("astronomy fetch failed", String(err));
      state.astroFailedTs = now;
      return false;
    }
  }

  async ensureForecast(state, now) {
    if (state.forecast && now - state.forecast.updated_ts < ASTRO_REFRESH_S) return false;
    if (state.forecastFailedTs && now - state.forecastFailedTs < 300) return false;
    const plz = String(this.env.FORECAST_PLZ || "895200");
    const url = `https://app-prod-ws.meteoswiss-app.ch/v2/forecast?plz=${encodeURIComponent(plz)}`;
    try {
      const resp = await fetch(url, {
        headers: {
          accept: "application/json",
          "user-agent": "android-31 ch.admin.meteoswiss-2160000",
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!resp.ok) throw new Error(`meteoswiss ${resp.status}`);
      const j = await resp.json();
      const raw = Array.isArray(j.regionForecast)
        ? j.regionForecast
        : Array.isArray(j.forecast)
          ? j.forecast
          : [];
      const days = raw.slice(0, 7).map((d) => ({
        date: d.dayDate,
        icon: d.iconDayV2 ?? d.iconDay ?? null,
        temp_max: d.temperatureMax ?? null,
        temp_min: d.temperatureMin ?? null,
        precipitation: d.precipitation ?? null,
      }));
      if (!days.length) throw new Error("meteoswiss empty forecast");
      state.forecast = { source: "MeteoSwiss", days, updated_ts: now };
      state.forecastFailedTs = 0;
      return true;
    } catch (err) {
      console.error("forecast fetch failed", String(err));
      state.forecastFailedTs = now;
      return false;
    }
  }

  async ensureWarnings(state, now) {
    if (state.warnings && now - state.warnings.updated_ts < ASTRO_REFRESH_S) return false;
    if (state.warningsFailedTs && now - state.warningsFailedTs < 300) return false;
    const plz = String(this.env.FORECAST_PLZ || "895200");
    const url = `https://app-prod-ws.meteoswiss-app.ch/v1/plzDetail?plz=${encodeURIComponent(plz)}`;
    try {
      const resp = await fetch(url, {
        headers: {
          accept: "application/json",
          "accept-language": "en",
          "user-agent": "android-31 ch.admin.meteoswiss-2160000",
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!resp.ok) throw new Error(`meteoswiss warnings ${resp.status}`);
      const j = await resp.json();
      const raw = Array.isArray(j.warnings) ? j.warnings : [];
      const clean = (s) =>
        String(s || "")
          .replace(/<[^>]*>/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 600);
      const seen = new Set();
      const items = [];
      for (const w of raw) {
        if (!w || typeof w !== "object") continue;
        const typeCode = w.warnType == null ? null : Number(w.warnType);
        const level = Number(w.warnLevel) || 0;
        const region = w.regionId ?? null;
        const key = `${typeCode}|${level}|${region}|${w.validFrom ?? ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const links = Array.isArray(w.links) ? w.links : [];
        const link = links.find((l) => l && typeof l === "object" && l.url)?.url || null;
        const text = clean(w.text || w.htmlText || "");
        if (!text && !typeCode) continue;
        items.push({
          type: typeCode,
          type_label: WARN_TYPE_LABELS[typeCode] || "Weather warning",
          level,
          region_id: region,
          valid_from: w.validFrom ?? null,
          valid_until: w.validUntil ?? w.validTo ?? null,
          outlook: !!w.outlook,
          text,
          link,
        });
      }
      items.sort((a, b) => (b.level || 0) - (a.level || 0));
      state.warnings = { source: "MeteoSwiss", items, updated_ts: now };
      state.warningsFailedTs = 0;
      return true;
    } catch (err) {
      console.error("warnings fetch failed", String(err));
      state.warningsFailedTs = now;
      return false;
    }
  }

  buildSnapshot(state, now) {
    const solarMin = Number(this.env.SOLAR_MIN_LUX || 1000);
    ensurePeriods(state, now);

    pruneState(state, now);
    const out = state.outdoor;
    const latest = out.latest;
    let outdoor = null;
    if (latest && latest.temp_C != null) {
      const temp = latest.temp_C;
      const hum = latest.humidity ?? 0;
      const wind = latest.wind_avg_km_h ?? 0;
      const [feels, feelsKind] = feelsLike(temp, wind, hum);
      const rain = rainSummary(state, now);
      const rose = Array.from({ length: 16 }, () => [0, 0, 0, 0]);
      for (const [, sector, cls] of out.windSamples) rose[sector][cls] += 1;
      const packetTimes = out.packetTimes;
      let dropped = 0;
      if (packetTimes.length) {
        const first = Math.min(...packetTimes);
        const last = Math.max(...packetTimes);
        const expected = Math.floor(Math.max(0, last - first) / PACKET_INTERVAL_S) + 1;
        dropped = Math.max(0, expected - packetTimes.length);
      }
      let hourGust = null;
      let hourRain = 0;
      for (const [, gust] of out.gustSamples) {
        if (gust != null) hourGust = hourGust == null ? gust : Math.max(hourGust, gust);
      }
      for (const [ts, delta] of out.rainTips) if (ts >= now - 3600) hourRain += delta;
      const lux = latest.light_lux;
      outdoor = {
        ts: latest.ts,
        id: this.isPublic ? null : latest.id,
        temp_C: temp,
        humidity: latest.humidity,
        wind_avg_km_h: latest.wind_avg_km_h,
        wind_gust_km_h: latest.wind_gust_km_h,
        wind_dir_deg: latest.wind_dir_deg,
        rain_mm: latest.rain_mm,
        uvi: latest.uvi,
        light_lux: lux,
        battery_ok: latest.battery_ok,
        battery_estimate: batteryEstimate(state, now, solarMin),
        power_source: lux == null ? null : lux >= solarMin ? "solar" : "battery",
        solar_min_lux: solarMin,
        station_live_ts: state.stationLiveTs,
        station_days: state.stationLiveTs
          ? round(Math.max(0, (now - state.stationLiveTs) / 86400), 1)
          : null,
        feels_like_C: feels,
        feels_like_kind: feelsKind,
        wind_chill_C: windChill(temp, wind),
        heat_index_C: heatIndex(temp, hum),
        dew_point_C: hum > 0 ? dewPoint(temp, hum) : null,
        rain,
        health: {
          last_packet_ts: latest.ts,
          age_s: Math.max(0, now - latest.ts),
          interval_s: PACKET_INTERVAL_S,
          packets_24h: packetTimes.length,
          dropped_24h: dropped,
          battery_low_packets: out.low_battery_packets || 0,
          rssi: latest.rssi,
          snr: latest.snr,
        },
        day: {
          tmin: out.day.tmin,
          tmax: out.day.tmax,
          hmin: out.day.hmin,
          hmax: out.day.hmax,
          rain_mm: round(out.day.rain_mm || 0, 3),
          gust_max: out.day.gust_max,
        },
        hour: { rain_mm: round(hourRain, 3), gust_max: hourGust },
        last_rain_ts: rain.last_rain_ts,
        wind_rose: rose,
        wind_rose_hours: 24,
      };
      delete outdoor.rain.last_rain_ts;
    }
    return {
      server_now: now,
      outdoor,
      indoor: this.isPublic ? [] : buildIndoorRows(state, now),
      indoor_public: this.isPublic ? buildIndoorPublicRows(state, now) : [],
      astronomy: state.astro,
      forecast: state.forecast,
      warnings: state.warnings,
      extrema: buildExtrema(state, now),
    };
  }

  async backfillRainExtrema(state, starts) {
    const where = this.isPublic ? "AND visibility = 'public'" : "";
    const result = await this.env.DB.prepare(
      `SELECT observed_at, payload FROM events
       WHERE source = 'outdoor' ${where} AND observed_at >= ?
       ORDER BY observed_at, seq LIMIT 50000`
    )
      .bind(starts.ytd.start)
      .all();
    const tips = [];
    for (const row of result.results || []) {
      const ts = Number(row.observed_at);
      if (!Number.isFinite(ts)) continue;
      let d;
      try {
        d = JSON.parse(row.payload);
      } catch {
        continue;
      }
      const delta = Number(d.rain_delta);
      if (!(delta > 0)) continue;
      let rate10 = delta;
      for (let j = tips.length - 1; j >= 0; j--) {
        if (tips[j][0] < ts - 600) break;
        rate10 += tips[j][1];
      }
      tips.push([ts, delta]);
      const rate = round((rate10 * 3600) / 600, 2);
      for (const p of PERIODS) {
        if (ts < starts[p].start) continue;
        const store = (state.periods[p].values.rain_rate_mm_h ||= {});
        if (!store.max || rate > store.max[0]) store.max = [rate, ts];
      }
    }
  }

  async ensureRainExtrema(state, starts) {
    if ((state.rainExtremaVersion || 0) >= 1) return false;
    await this.backfillRainExtrema(state, starts);
    state.rainExtremaVersion = 1;
    this.saveState(state);
    return true;
  }

  async catchUpOldBacklog(state, now) {
    if ((state.singlePathVersion || 0) >= 1) return false;
    const starts = ensurePeriods(state, now);
    const solarMin = Number(this.env.SOLAR_MIN_LUX || 1000);
    const where = this.isPublic ? "AND visibility = 'public'" : "";
    let changed = false;
    let processed = 0;
    for (let round = 0; round < 20 && processed < 20000; round++) {
      const result = await this.env.DB.prepare(
        `SELECT seq, event_id, visibility, source, observed_at, payload
         FROM events WHERE seq > ? ${where} ORDER BY seq LIMIT 500`
      )
        .bind(state.liveCursor || 0)
        .all();
      const rows = result.results || [];
      if (!rows.length) break;
      const acc = new Map();
      let liveChanged = false;
      this.ctx.storage.transactionSync(() => {
        for (const row of rows) {
          const seq = Number(row.seq);
          if (!Number.isFinite(seq) || seq <= state.liveCursor) continue;
          let parsed = null;
          try {
            parsed = JSON.parse(row.payload);
          } catch {
            parsed = null;
          }
          if (parsed) {
            const event = {
              seq,
              event_id: row.event_id,
              visibility: row.visibility,
              source: row.source,
              observed_at: row.observed_at,
              data: parsed,
            };
            this.accumulateBucket(acc, event, parsed);
            if (event.source === "indoor") applyIndoorEvent(state, event, now);
            else applyOutdoorEvent(state, event, starts, now, solarMin);
            liveChanged = true;
          }
          state.liveCursor = seq;
        }
        if (acc.size) this.upsertBuckets(acc);
        if (liveChanged) pruneState(state, now);
        this.saveState(state);
      });
      if (liveChanged) changed = true;
      processed += rows.length;
      if (rows.length < 500) break;
    }
    state.singlePathVersion = 1;
    this.saveState(state);
    return changed;
  }

  async applyEventBatch(events) {
    await this.ready;
    const now = Math.floor(Date.now() / 1000);
    const state = this.state;
    const starts = ensurePeriods(state, now);
    const solarMin = Number(this.env.SOLAR_MIN_LUX || 1000);
    let applied = 0;
    const acc = new Map();
    const sorted = [...events].sort((a, b) => Number(a.seq) - Number(b.seq));
    this.ctx.storage.transactionSync(() => {
      for (const event of sorted) {
        const seq = Number(event.seq);
        if (!Number.isFinite(seq) || seq <= state.liveCursor) continue;
        let data;
        try {
          data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        } catch {
          state.liveCursor = seq;
          continue;
        }
        const ev = {
          seq,
          event_id: event.event_id,
          visibility: event.visibility,
          source: event.source,
          observed_at: Number(event.observed_at),
          data,
        };
        if (ev.source === "indoor") {
          applyIndoorEvent(state, ev, now);
        } else {
          applyOutdoorEvent(state, ev, starts, now, solarMin);
        }
        this.accumulateBucket(acc, ev, data);
        state.liveCursor = seq;
        applied++;
      }
      if (applied) {
        this.upsertBuckets(acc);
        pruneState(state, now);
        this.saveState(state);
      }
    });
    if (applied) await this.broadcast(this.buildSnapshot(state, now));
    return { ok: true, applied };
  }

  accumulateBucket(acc, event, data) {
    const ts = Number(event.observed_at);
    if (!Number.isFinite(ts)) return;
    const outdoor = event.source === "outdoor";
    const mac = outdoor ? "outdoor" : String(data.mac || "indoor").toUpperCase();
    const num = (v) => {
      if (v == null || v === "") return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    const temp = num(data.temp_C ?? data.temp);
    const hum = num(data.humidity);
    const windAvg = outdoor ? num(data.wind_avg_km_h) : null;
    const gust = outdoor ? num(data.wind_gust_km_h) : null;
    const rain = outdoor ? num(data.rain_delta) : null;
    const lux = outdoor ? num(data.light_lux) : null;
    const uvi = outdoor ? num(data.uvi) : null;
    const dir = outdoor ? num(data.wind_dir_deg) : null;
    let sin = 0;
    let cos = 0;
    if (dir != null) {
      const rad = (dir * Math.PI) / 180;
      sin = Math.sin(rad);
      cos = Math.cos(rad);
    }
    for (const { res } of RESOLUTIONS) {
      const bucket = Math.floor(ts / res) * res;
      const key = `${res}|${bucket}|${mac}`;
      let a = acc.get(key);
      if (!a) {
        a = {
          res,
          ts: bucket,
          mac,
          n: 0,
          temp_n: 0,
          temp_sum: 0,
          hum_n: 0,
          hum_sum: 0,
          wind_n: 0,
          wind_avg_sum: 0,
          wind_gust_max: null,
          rain_n: 0,
          rain_sum: 0,
          lux_n: 0,
          lux_sum: 0,
          uvi_n: 0,
          uvi_max: null,
          dir_n: 0,
          sin_sum: 0,
          cos_sum: 0,
        };
        acc.set(key, a);
      }
      a.n += 1;
      if (temp != null) {
        a.temp_n += 1;
        a.temp_sum += temp;
      }
      if (hum != null) {
        a.hum_n += 1;
        a.hum_sum += hum;
      }
      if (windAvg != null) {
        a.wind_n += 1;
        a.wind_avg_sum += windAvg;
      }
      if (gust != null && (a.wind_gust_max == null || gust > a.wind_gust_max)) a.wind_gust_max = gust;
      if (rain != null) {
        a.rain_n += 1;
        a.rain_sum += rain;
      }
      if (lux != null) {
        a.lux_n += 1;
        a.lux_sum += lux;
      }
      if (uvi != null) {
        a.uvi_n += 1;
        if (a.uvi_max == null || uvi > a.uvi_max) a.uvi_max = uvi;
      }
      if (dir != null) {
        a.dir_n += 1;
        a.sin_sum += sin;
        a.cos_sum += cos;
      }
    }
  }

  upsertBuckets(acc) {
    for (const a of acc.values()) {
      this.sql.exec(
        `INSERT INTO buckets2 (${BUCKET_COLUMNS})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(res, ts, mac) DO UPDATE SET
           n = n + excluded.n,
           temp_n = temp_n + excluded.temp_n,
           temp_sum = temp_sum + excluded.temp_sum,
           hum_n = hum_n + excluded.hum_n,
           hum_sum = hum_sum + excluded.hum_sum,
           wind_n = wind_n + excluded.wind_n,
           wind_avg_sum = wind_avg_sum + excluded.wind_avg_sum,
           wind_gust_max = CASE
             WHEN excluded.wind_gust_max IS NULL THEN wind_gust_max
             WHEN wind_gust_max IS NULL OR excluded.wind_gust_max > wind_gust_max THEN excluded.wind_gust_max
             ELSE wind_gust_max END,
           rain_n = rain_n + excluded.rain_n,
           rain_sum = rain_sum + excluded.rain_sum,
           lux_n = lux_n + excluded.lux_n,
           lux_sum = lux_sum + excluded.lux_sum,
           uvi_n = uvi_n + excluded.uvi_n,
           uvi_max = CASE
             WHEN excluded.uvi_max IS NULL THEN uvi_max
             WHEN uvi_max IS NULL OR excluded.uvi_max > uvi_max THEN excluded.uvi_max
             ELSE uvi_max END,
           dir_n = dir_n + excluded.dir_n,
           sin_sum = sin_sum + excluded.sin_sum,
           cos_sum = cos_sum + excluded.cos_sum`,
        a.res,
        a.ts,
        a.mac,
        a.n,
        a.temp_n,
        a.temp_sum,
        a.hum_n,
        a.hum_sum,
        a.wind_n,
        a.wind_avg_sum,
        a.wind_gust_max,
        a.rain_n,
        a.rain_sum,
        a.lux_n,
        a.lux_sum,
        a.uvi_n,
        a.uvi_max,
        a.dir_n,
        a.sin_sum,
        a.cos_sum
      );
    }
  }

  async archiveCompletedDay(now) {
    // The private room sees every event; archive only after both rooms have consumed the day.
    if (this.isPublic) return false;
    const bucket = this.env.ARCHIVE;
    if (!bucket) return false;
    const daySec = 86400;
    const today = Math.floor(now / daySec) * daySec;
    const dayStart = today - daySec;
    const key = new Date(dayStart * 1000).toISOString().slice(0, 10);
    const state = this.state;
    if (state.lastArchiveDay === key) return false;
    const cursors = await this.env.DB.prepare("SELECT room, cursor FROM room_cursors").all();
    const byRoom = Object.fromEntries((cursors.results || []).map((r) => [r.room, Number(r.cursor) || 0]));
    const maxAll = await this.env.DB.prepare(
      "SELECT MAX(seq) AS m FROM events WHERE received_at >= ? AND received_at < ?"
    )
      .bind(dayStart, today)
      .first();
    const maxPublic = await this.env.DB.prepare(
      "SELECT MAX(seq) AS m FROM events WHERE visibility = 'public' AND received_at >= ? AND received_at < ?"
    )
      .bind(dayStart, today)
      .first();
    if ((maxAll?.m || 0) > (byRoom.private || 0)) return false;
    if ((maxPublic?.m || 0) > (byRoom.public || 0)) return false;
    let archivedAny = false;
    for (const visibility of ["public", "private"]) {
      const prefix = visibility;
      const allRows = [];
      let cursor = 0;
      while (true) {
        const res = await this.env.DB.prepare(
          `SELECT seq, event_id, visibility, source, observed_at, received_at, schema_version, payload
           FROM events
           WHERE visibility = ? AND received_at >= ? AND received_at < ? AND seq > ?
           ORDER BY seq LIMIT 1000`
        )
          .bind(visibility, dayStart, today, cursor)
          .all();
        const rows = res.results || [];
        if (!rows.length) break;
        for (const row of rows) allRows.push(row);
        cursor = rows[rows.length - 1].seq;
        if (rows.length < 1000) break;
      }
      if (!allRows.length) continue;
      archivedAny = true;
      const lines = allRows.map((r) => JSON.stringify(r)).join("\n") + "\n";
      await bucket.put(`events/${prefix}/${key.slice(0, 7)}/${key}.jsonl`, lines, {
        httpMetadata: { contentType: "application/x-ndjson" },
      });
      for (let i = 0; i < allRows.length; i += 100) {
        const chunk = allRows.slice(i, i + 100).map((r) => r.seq);
        const ph = chunk.map(() => "?").join(",");
        await this.env.DB.prepare(`DELETE FROM events WHERE seq IN (${ph})`).bind(...chunk).run();
      }
    }
    state.lastArchiveDay = key;
    return archivedAny;
  }

  async syncProvidersFromPublic(state, now) {
    const stale =
      !state.astro ||
      now - (state.astro.updated_ts || 0) >= ASTRO_REFRESH_S ||
      !state.forecast ||
      now - (state.forecast.updated_ts || 0) >= ASTRO_REFRESH_S ||
      !state.warnings ||
      now - (state.warnings.updated_ts || 0) >= ASTRO_REFRESH_S;
    if (!stale) return false;
    try {
      const id = this.env.ROOM.idFromName("public");
      const resp = await this.env.ROOM.get(id).fetch("https://room/provider-cache", {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!resp.ok) return false;
      const cached = await resp.json();
      let changed = false;
      if (cached.astro) {
        state.astro = cached.astro;
        changed = true;
      }
      if (cached.forecast) {
        state.forecast = cached.forecast;
        changed = true;
      }
      if (cached.warnings) {
        state.warnings = cached.warnings;
        changed = true;
      }
      if (cached.forecastFailedTs) state.forecastFailedTs = cached.forecastFailedTs;
      if (cached.warningsFailedTs) state.warningsFailedTs = cached.warningsFailedTs;
      if (cached.astroFailedTs) state.astroFailedTs = cached.astroFailedTs;
      return changed;
    } catch (err) {
      console.error("provider cache sync failed", String(err));
      return false;
    }
  }

  async runAlarm() {
    await this.ready;
    const now = Math.floor(Date.now() / 1000);
    const state = this.state;
    if ((state.archiveVersion || 0) < 2) {
      state.lastArchiveDay = null;
      state.archiveVersion = 2;
    }
    if (!this.isPublic && (state.providerCacheVersion || 0) < 2) {
      state.astro = null;
      state.forecast = null;
      state.warnings = null;
      state.providerCacheVersion = 2;
    }
    const starts = ensurePeriods(state, now);
    let changed = false;
    if (await this.ensureRainExtrema(state, starts)) changed = true;
    if (this.isPublic) {
      if (await this.ensureAstronomy(state, now)) changed = true;
      if (await this.ensureForecast(state, now)) changed = true;
      if (await this.ensureWarnings(state, now)) changed = true;
    } else if (await this.syncProvidersFromPublic(state, now)) {
      changed = true;
    }
    for (const { res, maxAge } of RESOLUTIONS) {
      this.sql.exec("DELETE FROM buckets2 WHERE res = ? AND ts < ?", res, now - maxAge);
    }
    await this.env.DB.prepare(
      "INSERT INTO room_cursors (room, cursor) VALUES (?, ?) ON CONFLICT(room) DO UPDATE SET cursor = excluded.cursor"
    )
      .bind(this.isPublic ? "public" : "private", state.liveCursor || 0)
      .run();
    if (await this.archiveCompletedDay(now)) changed = true;
    pruneState(state, now);
    if (this.isPublic) {
      const pwsDue = pwsUploadDue(state, this.env, now);
      const wcDue = weathercloudUploadDue(state, this.env, now);
      const awekasDue = awekasUploadDue(state, this.env, now);
      if (pwsDue || wcDue || awekasDue) {
        const outdoor = this.buildSnapshot(state, now).outdoor;
        await Promise.all([
          pwsDue ? uploadWunderground(state, outdoor, this.env, now) : null,
          wcDue ? uploadWeathercloud(state, outdoor, this.env, now) : null,
          awekasDue ? uploadAwekas(state, outdoor, this.env, now) : null,
        ]);
      }
    }
    this.saveState(state);
    if (changed) await this.broadcast(this.buildSnapshot(state, now));
  }

  async alarm() {
    try {
      await this.ready;
      await this.runAlarm();
    } catch (err) {
      console.error("alarm failed", String(err));
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + ALARM_INTERVAL_MS);
    }
  }

  async broadcast(snapshot) {
    const msg = JSON.stringify({ type: "live", ...snapshot });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(msg);
      } catch {
        // socket closed between list and send
      }
    }
  }

  async buildHistory(state, hours, now) {
    const res = HIST_RES[hours];
    const since = now - hours * 3600;
    const rows = this.sql
      .exec(
        `SELECT ts, mac, n, temp_n, temp_sum, hum_n, hum_sum, wind_n, wind_avg_sum, wind_gust_max,
                rain_n, rain_sum, lux_n, lux_sum, uvi_n, uvi_max, dir_n, sin_sum, cos_sum
         FROM buckets2 WHERE res = ? AND ts >= ? ORDER BY ts`,
        res,
        since
      )
      .toArray();
    const outdoor = [];
    const indoor = {};
    for (const r of rows) {
      const temp = r.temp_n ? r.temp_sum / r.temp_n : null;
      const hum = r.hum_n ? r.hum_sum / r.hum_n : null;
      const windAvg = r.wind_n ? r.wind_avg_sum / r.wind_n : null;
      const s = Number(r.sin_sum) || 0;
      const c = Number(r.cos_sum) || 0;
      let windDir = null;
      if (r.dir_n && (Math.abs(s) > 1e-6 || Math.abs(c) > 1e-6)) {
        windDir = round(((Math.atan2(s, c) * 180) / Math.PI + 360) % 360, 1);
      }
      if (r.mac === "outdoor") {
        const [fl] = temp == null ? [null, "air temperature"] : feelsLike(temp, windAvg ?? 0, hum ?? 0);
        outdoor.push({
          ts: r.ts,
          temp,
          humidity: hum,
          wind_avg: windAvg,
          wind_gust: r.wind_gust_max ?? null,
          rain: r.rain_n ? Number(r.rain_sum) || 0 : null,
          lux: r.lux_n ? r.lux_sum / r.lux_n : null,
          uvi: r.uvi_n ? r.uvi_max ?? null : null,
          wind_dir: windDir,
          feels_like: temp == null ? null : fl,
          wind_chill: windChill(temp, windAvg),
          dew_point: hum > 0 ? dewPoint(temp, hum) : null,
          heat_index: heatIndex(temp, hum),
        });
      } else {
        const name = state.indoor?.[r.mac]?.name || r.mac;
        (indoor[name] ||= []).push({
          ts: r.ts,
          temp,
          humidity: hum,
        });
      }
    }
    return {
      bucket: res,
      hours,
      since,
      now,
      outdoor,
      indoor: this.isPublic ? {} : indoor,
    };
  }

  async fetch(request) {
    await this.ready;
    const url = new URL(request.url);
    const now = Math.floor(Date.now() / 1000);
    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }
      const snapshot = this.buildSnapshot(this.state, now);
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ type: "snapshot", ...snapshot }));
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === "/summary") {
      return jsonResponse(this.buildSnapshot(this.state, now));
    }
    if (url.pathname === "/history") {
      const hours = Number(url.searchParams.get("hours") || 24);
      if (!HIST_RES[hours]) return jsonResponse({ error: "unsupported hours" }, 400);
      const payload = await this.buildHistory(this.state, hours, now);
      return jsonResponse(payload);
    }
    if (url.pathname === "/provider-cache" && this.isPublic) {
      return jsonResponse({
        astro: this.state.astro,
        forecast: this.state.forecast,
        warnings: this.state.warnings,
        astroFailedTs: this.state.astroFailedTs,
        forecastFailedTs: this.state.forecastFailedTs,
        warningsFailedTs: this.state.warningsFailedTs,
      });
    }
    if (url.pathname === "/apply" && request.method === "POST") {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: "bad json" }, 400);
      }
      const events = Array.isArray(body.events) ? body.events : [body];
      return jsonResponse(await this.applyEventBatch(events));
    }
    return new Response("Not found", { status: 404 });
  }

  async webSocketClose(ws) {
    try {
      ws.close();
    } catch {
      // already closed
    }
  }

  async webSocketError(ws) {
    try {
      ws.close();
    } catch {
      // already closed
    }
  }
}
