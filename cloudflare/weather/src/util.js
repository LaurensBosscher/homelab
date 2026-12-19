export const TZ = "Europe/Zurich";
export const PACKET_INTERVAL_S = 20;
export const RAIN_EVENT_GAP_S = 3600;
export const BATTERY_ONLY_DAYS = [270, 360];
export const SOLAR_FUTURE_CAP = 0.40;

const TZ_PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const pad = (n) => String(n).padStart(2, "0");

export function tzParts(ts) {
  const out = {};
  for (const p of TZ_PARTS.formatToParts(new Date(ts * 1000))) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  return out;
}

function tzOffset(ts) {
  const p = tzParts(ts);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000;
  return asUtc - ts;
}

function localMidnightUtc(y, m, d) {
  const guess = Date.UTC(y, m - 1, d) / 1000;
  let offset = tzOffset(guess);
  let ts = guess - offset;
  offset = tzOffset(ts);
  return guess - offset;
}

export function periodStarts(nowSec) {
  const p = tzParts(nowSec);
  const dayStart = localMidnightUtc(p.year, p.month, p.day);
  const dow = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  const monday = new Date(Date.UTC(p.year, p.month - 1, p.day - ((dow + 6) % 7)));
  const weekStart = localMidnightUtc(monday.getUTCFullYear(), monday.getUTCMonth() + 1, monday.getUTCDate());
  const monthStart = localMidnightUtc(p.year, p.month, 1);
  const yearStart = localMidnightUtc(p.year, 1, 1);
  return {
    day: { key: `${p.year}-${pad(p.month)}-${pad(p.day)}`, start: dayStart },
    wtd: {
      key: `${monday.getUTCFullYear()}-${pad(monday.getUTCMonth() + 1)}-${pad(monday.getUTCDate())}`,
      start: weekStart,
    },
    mtd: { key: `${p.year}-${pad(p.month)}`, start: monthStart },
    ytd: { key: String(p.year), start: yearStart },
  };
}

export function localDayKey(ts) {
  return periodStarts(ts).day.key;
}

export function parseIsoSeconds(value) {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

export function dewPoint(t, h) {
  if (t == null || h == null || h <= 0) return null;
  const a = 17.62;
  const b = 243.12;
  const g = Math.log(h / 100) + (a * t) / (b + t);
  return (b * g) / (a - g);
}

export function heatIndex(t, h) {
  if (t == null || h == null || t < 26.7 || h <= 0) return null;
  const f = (t * 9) / 5 + 32;
  let hi =
    -42.379 +
    2.04901523 * f +
    10.14333127 * h -
    0.22475541 * f * h -
    0.00683783 * f * f -
    0.05481717 * h * h +
    0.00122874 * f * f * h +
    0.00085282 * f * h * h -
    0.00000199 * f * f * h * h;
  if (h < 13 && f >= 80 && f <= 112) {
    hi -= ((13 - h) / 4) * Math.sqrt((17 - Math.abs(f - 95)) / 17);
  } else if (h > 85 && f >= 80 && f <= 87) {
    hi += ((h - 85) / 10) * ((87 - f) / 5);
  }
  return ((hi - 32) * 5) / 9;
}

export function windChill(t, windKmh) {
  if (t == null || windKmh == null || t > 10 || windKmh < 4.8) return null;
  const v = Math.pow(windKmh, 0.16);
  return 13.12 + 0.6215 * t - 11.37 * v + 0.3965 * t * v;
}

export function feelsLike(t, windKmh, h) {
  const wc = windChill(t, windKmh);
  if (wc != null) return [wc, "wind chill"];
  if (h != null && h >= 40) {
    const hi = heatIndex(t, h);
    if (hi != null) return [hi, "heat index"];
  }
  return [t, "air temperature"];
}

export function round(value, digits = 1) {
  if (value == null || !Number.isFinite(value)) return null;
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

export function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function bytesToHex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
