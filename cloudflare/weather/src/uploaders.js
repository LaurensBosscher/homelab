const WU_ENDPOINT = "https://rtupdate.wunderground.com/weatherstation/updateweatherstation.php";
const WC_ENDPOINT = "https://api.weathercloud.net/v01/set";
const AWEKAS_ENDPOINT = "https://data.awekas.at/eingabe_pruefung.php";
export const PWS_UPLOAD_INTERVAL_S = 300;
export const WEATHERCLOUD_INTERVAL_S = 600;
export const AWEKAS_INTERVAL_S = 300;
const PWS_MAX_AGE_S = 600;
const UPLOAD_TIMEOUT_MS = 5000;

const slotDue = (lastSlot, interval, now) => lastSlot !== Math.floor(now / interval);

export function pwsUploadDue(state, env, now) {
  if (!env.WUNDERGROUND_STATION_ID || !env.WUNDERGROUND_STATION_KEY) return false;
  return slotDue(state.pwsUploadSlot, PWS_UPLOAD_INTERVAL_S, now);
}

export function weathercloudUploadDue(state, env, now) {
  if (!env.WEATHERCLOUD_DEVICE_ID || !env.WEATHERCLOUD_DEVICE_KEY) return false;
  return slotDue(state.wcUploadSlot, WEATHERCLOUD_INTERVAL_S, now);
}

export function awekasUploadDue(state, env, now) {
  if (!env.AWEKAS_USERNAME || !env.AWEKAS_PASSWORD) return false;
  return slotDue(state.awekasUploadSlot, AWEKAS_INTERVAL_S, now);
}

const cToF = (c) => (c * 9) / 5 + 32;
const fixed = (n, digits = 2) => (Number.isFinite(n) ? n.toFixed(digits) : null);
const mmToIn = (mm) => mm / 25.4;
const tenths = (n) => Math.round(n * 10);
const kmhToMph = (kmh) => kmh / 1.609344;
const kmhToMsTenths = (kmh) => Math.round((kmh / 3.6) * 10);
const compassDeg = (deg) => ((Math.round(deg) % 360) + 360) % 360;

function utcDateTime(ts) {
  const d = new Date(ts * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return {
    date: `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`,
    time: `${p(d.getUTCHours())}${p(d.getUTCMinutes())}`,
  };
}

const ZURICH_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Zurich",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function zurichDateTime(ts) {
  const parts = Object.fromEntries(
    ZURICH_FMT.formatToParts(new Date(ts * 1000)).map((p) => [p.type, p.value])
  );
  return {
    date: `${parts.day}.${parts.month}.${parts.year}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_K = Array.from(
  { length: 64 },
  (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0
);

// Workers Web Crypto has no MD5; AWEKAS authenticates with md5(password) hex.
export function md5Hex(input) {
  const bytes = new TextEncoder().encode(String(input));
  const bitLen = bytes.length * 8;
  const total = (((bytes.length + 8) >> 6) + 1) * 64;
  const buf = new Uint8Array(total);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(total - 8, bitLen >>> 0, true);
  view.setUint32(total - 4, Math.floor(bitLen / 0x100000000), true);
  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const m = new Uint32Array(16);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) m[i] = view.getUint32(off + i * 4, true);
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i++) {
      let f;
      let g;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const t = (f + a + MD5_K[i] + m[g]) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + ((t << MD5_S[i]) | (t >>> (32 - MD5_S[i])))) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }
  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, a0, true);
  ov.setUint32(4, b0, true);
  ov.setUint32(8, c0, true);
  ov.setUint32(12, d0, true);
  return Array.from(out, (x) => x.toString(16).padStart(2, "0")).join("");
}

const isStale = (outdoor) => !(outdoor?.health?.age_s <= PWS_MAX_AGE_S);

// Weather Underground takes imperial units: °F, mph, inches, UTC. Wind is
// reported even though the anemometer is sheltered under the roofline; pressure
// is omitted because the Vevor 7-in-1 frame has no barometer.
export function wundergroundQuery(outdoor, env) {
  const params = new URLSearchParams();
  params.set("ID", env.WUNDERGROUND_STATION_ID);
  params.set("PASSWORD", env.WUNDERGROUND_STATION_KEY);
  params.set("action", "updateraw");
  params.set("dateutc", "now");
  if (Number.isFinite(outdoor.temp_C)) params.set("tempf", fixed(cToF(outdoor.temp_C)));
  if (Number.isFinite(outdoor.humidity)) params.set("humidity", String(Math.round(outdoor.humidity)));
  if (Number.isFinite(outdoor.dew_point_C)) params.set("dewptf", fixed(cToF(outdoor.dew_point_C)));
  if (Number.isFinite(outdoor.hour?.rain_mm)) params.set("rainin", fixed(mmToIn(outdoor.hour.rain_mm)));
  if (Number.isFinite(outdoor.day?.rain_mm)) params.set("dailyrainin", fixed(mmToIn(outdoor.day.rain_mm)));
  if (Number.isFinite(outdoor.wind_avg_km_h)) params.set("windspeedmph", fixed(kmhToMph(outdoor.wind_avg_km_h)));
  if (Number.isFinite(outdoor.wind_gust_km_h)) params.set("windgustmph", fixed(kmhToMph(outdoor.wind_gust_km_h)));
  if (Number.isFinite(outdoor.wind_dir_deg)) params.set("winddir", String(compassDeg(outdoor.wind_dir_deg)));
  if (Number.isFinite(outdoor.uvi)) params.set("UV", String(Math.max(0, Math.round(outdoor.uvi))));
  return params;
}

// Weather Cloud takes metric values scaled by 10 (except humidity). Wind is
// reported (m/s ×10) despite the sheltered site; pressure is omitted because
// there is no barometer, and solar radiation is not derived from the lux sensor.
export function weathercloudQuery(outdoor, env) {
  const params = new URLSearchParams();
  params.set("wid", env.WEATHERCLOUD_DEVICE_ID);
  params.set("key", env.WEATHERCLOUD_DEVICE_KEY);
  if (Number.isFinite(outdoor.temp_C)) params.set("temp", String(tenths(outdoor.temp_C)));
  if (Number.isFinite(outdoor.humidity)) params.set("hum", String(Math.round(outdoor.humidity)));
  if (Number.isFinite(outdoor.dew_point_C)) params.set("dew", String(tenths(outdoor.dew_point_C)));
  if (Number.isFinite(outdoor.day?.rain_mm)) params.set("rain", String(tenths(outdoor.day.rain_mm)));
  if (Number.isFinite(outdoor.rain?.rate_mm_h)) params.set("rainrate", String(tenths(outdoor.rain.rate_mm_h)));
  if (Number.isFinite(outdoor.wind_avg_km_h)) {
    const speed = String(Math.max(0, kmhToMsTenths(outdoor.wind_avg_km_h)));
    params.set("wspd", speed);
    params.set("wspdavg", speed);
  }
  if (Number.isFinite(outdoor.wind_gust_km_h)) {
    params.set("wspdhi", String(Math.max(0, kmhToMsTenths(outdoor.wind_gust_km_h))));
  }
  if (Number.isFinite(outdoor.wind_dir_deg)) {
    const dir = String(compassDeg(outdoor.wind_dir_deg));
    params.set("wdir", dir);
    params.set("wdiravg", dir);
  }
  if (Number.isFinite(outdoor.uvi)) params.set("uvi", String(tenths(outdoor.uvi)));
  if (Number.isFinite(outdoor.ts)) {
    const { date, time } = utcDateTime(outdoor.ts);
    params.set("date", date);
    params.set("time", time);
  }
  return params;
}

// AWEKAS legacy upload API: one semicolon-separated "val" with 25 fixed
// positions (empty = not available). Local date/time, md5(password). Wind is
// reported (km/h) despite the sheltered site; no pressure sensor, no solar
// radiation W/m².
export function awekasVal(outdoor, env, now) {
  const { date, time } = zurichDateTime(now);
  const fields = [
    env.AWEKAS_USERNAME,
    md5Hex(env.AWEKAS_PASSWORD),
    date,
    time,
    Number.isFinite(outdoor.temp_C) ? outdoor.temp_C.toFixed(1) : "",
    Number.isFinite(outdoor.humidity) ? String(Math.round(outdoor.humidity)) : "",
    "", // 7 air pressure hPa
    Number.isFinite(outdoor.day?.rain_mm) ? outdoor.day.rain_mm.toFixed(2) : "",
    Number.isFinite(outdoor.wind_avg_km_h) ? outdoor.wind_avg_km_h.toFixed(1) : "", // 9 wind speed km/h
    Number.isFinite(outdoor.wind_dir_deg) ? String(compassDeg(outdoor.wind_dir_deg)) : "", // 10 wind direction
    "", // 11 weather condition
    "", // 12 warning text
    "", // 13 snow height
    "en", // 14 language
    "", // 15 pressure tendency
    Number.isFinite(outdoor.wind_gust_km_h) ? outdoor.wind_gust_km_h.toFixed(1) : "", // 16 wind gust km/h
    "", // 17 solar radiation W/m²
    Number.isFinite(outdoor.uvi) ? outdoor.uvi.toFixed(1) : "",
    Number.isFinite(outdoor.light_lux) ? String(Math.max(0, Math.round(outdoor.light_lux))) : "",
    "", // 20 sunshine hours today
    "", // 21 soil temperature
    Number.isFinite(outdoor.rain?.rate_mm_h) ? outdoor.rain.rate_mm_h.toFixed(1) : "",
    "bosscher.ch", // 23 software
    env.PUBLIC_LOCATION_LON ?? "",
    env.PUBLIC_LOCATION_LAT ?? "",
  ];
  return fields.join(";");
}

export async function uploadWunderground(state, outdoor, env, now) {
  state.pwsUploadSlot = Math.floor(now / PWS_UPLOAD_INTERVAL_S);
  if (!outdoor) return false;
  if (isStale(outdoor)) {
    console.log("wunderground upload skipped: station data stale");
    return false;
  }
  const query = wundergroundQuery(outdoor, env);
  try {
    const resp = await fetch(`${WU_ENDPOINT}?${query}`, {
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    const body = (await resp.text()).trim();
    if (!resp.ok || !/success/i.test(body)) {
      console.error(`wunderground upload rejected status=${resp.status} body=${body.slice(0, 100)}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error("wunderground upload error", String(err));
    return false;
  }
}

export async function uploadWeathercloud(state, outdoor, env, now) {
  state.wcUploadSlot = Math.floor(now / WEATHERCLOUD_INTERVAL_S);
  if (!outdoor) return false;
  if (isStale(outdoor)) {
    console.log("weathercloud upload skipped: station data stale");
    return false;
  }
  const query = weathercloudQuery(outdoor, env);
  try {
    const resp = await fetch(`${WC_ENDPOINT}?${query}`, {
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    const body = (await resp.text()).trim();
    if (!resp.ok || body !== "200") {
      console.error(`weathercloud upload rejected status=${resp.status} body=${body.slice(0, 100)}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error("weathercloud upload error", String(err));
    return false;
  }
}

export async function uploadAwekas(state, outdoor, env, now) {
  state.awekasUploadSlot = Math.floor(now / AWEKAS_INTERVAL_S);
  if (!outdoor) return false;
  if (isStale(outdoor)) {
    console.log("awekas upload skipped: station data stale");
    return false;
  }
  const params = new URLSearchParams({ val: awekasVal(outdoor, env, now), output: "json" });
  try {
    const resp = await fetch(`${AWEKAS_ENDPOINT}?${params}`, {
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    const body = (await resp.text()).trim();
    let reply = null;
    try {
      reply = JSON.parse(body);
    } catch {
      reply = null;
    }
    if (reply && typeof reply.status === "number") {
      if (reply.status >= 2) return true;
      if (reply.status === 1) {
        console.error(
          `awekas upload partly stored error=${JSON.stringify(reply.error || {}).slice(0, 150)} disabled=${JSON.stringify(reply.disabled || {}).slice(0, 150)}`
        );
        return true;
      }
      console.error(`awekas upload rejected status=${reply.status} auth=${reply.authentication} body=${body.slice(0, 150)}`);
      return false;
    }
    if (resp.ok && /OK/i.test(body)) return true;
    console.error(`awekas upload rejected status=${resp.status} body=${body.slice(0, 100)}`);
    return false;
  } catch (err) {
    console.error("awekas upload error", String(err));
    return false;
  }
}
