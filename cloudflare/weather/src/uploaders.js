const WU_ENDPOINT = "https://rtupdate.wunderground.com/weatherstation/updateweatherstation.php";
const WC_ENDPOINT = "https://api.weathercloud.net/v01/set";
export const PWS_UPLOAD_INTERVAL_S = 300;
export const WEATHERCLOUD_INTERVAL_S = 600;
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

const cToF = (c) => (c * 9) / 5 + 32;
const fixed = (n, digits = 2) => (Number.isFinite(n) ? n.toFixed(digits) : null);
const mmToIn = (mm) => mm / 25.4;
const tenths = (n) => Math.round(n * 10);

function utcDateTime(ts) {
  const d = new Date(ts * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return {
    date: `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`,
    time: `${p(d.getUTCHours())}${p(d.getUTCMinutes())}`,
  };
}

const isStale = (outdoor) => !(outdoor?.health?.age_s <= PWS_MAX_AGE_S);

// Weather Underground takes imperial units: °F, inches, UTC. Wind and pressure
// are intentionally omitted: the anemometer is sheltered under the roofline and
// the Vevor 7-in-1 frame has no barometer.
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
  if (Number.isFinite(outdoor.uvi)) params.set("UV", String(Math.max(0, Math.round(outdoor.uvi))));
  return params;
}

// Weather Cloud takes metric values scaled by 10 (except humidity). Wind and
// pressure are omitted for the same reasons as above; solar radiation is not
// derived from the lux sensor.
export function weathercloudQuery(outdoor, env) {
  const params = new URLSearchParams();
  params.set("wid", env.WEATHERCLOUD_DEVICE_ID);
  params.set("key", env.WEATHERCLOUD_DEVICE_KEY);
  if (Number.isFinite(outdoor.temp_C)) params.set("temp", String(tenths(outdoor.temp_C)));
  if (Number.isFinite(outdoor.humidity)) params.set("hum", String(Math.round(outdoor.humidity)));
  if (Number.isFinite(outdoor.dew_point_C)) params.set("dew", String(tenths(outdoor.dew_point_C)));
  if (Number.isFinite(outdoor.day?.rain_mm)) params.set("rain", String(tenths(outdoor.day.rain_mm)));
  if (Number.isFinite(outdoor.rain?.rate_mm_h)) params.set("rainrate", String(tenths(outdoor.rain.rate_mm_h)));
  if (Number.isFinite(outdoor.uvi)) params.set("uvi", String(tenths(outdoor.uvi)));
  if (Number.isFinite(outdoor.ts)) {
    const { date, time } = utcDateTime(outdoor.ts);
    params.set("date", date);
    params.set("time", time);
  }
  return params;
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
