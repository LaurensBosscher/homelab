const WU_ENDPOINT = "https://rtupdate.wunderground.com/weatherstation/updateweatherstation.php";
export const PWS_UPLOAD_INTERVAL_S = 300;
const PWS_MAX_AGE_S = 600;
const WU_TIMEOUT_MS = 5000;

export function pwsUploadDue(state, env, now) {
  if (!env.WUNDERGROUND_STATION_ID || !env.WUNDERGROUND_STATION_KEY) return false;
  return state.pwsUploadSlot !== Math.floor(now / PWS_UPLOAD_INTERVAL_S);
}

const cToF = (c) => (c * 9) / 5 + 32;
const fixed = (n, digits = 2) => (Number.isFinite(n) ? n.toFixed(digits) : null);
const mmToIn = (mm) => mm / 25.4;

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

export async function uploadWunderground(state, outdoor, env, now) {
  state.pwsUploadSlot = Math.floor(now / PWS_UPLOAD_INTERVAL_S);
  if (!outdoor) return false;
  if (!(outdoor.health?.age_s <= PWS_MAX_AGE_S)) {
    console.log("wunderground upload skipped: station data stale");
    return false;
  }
  const query = wundergroundQuery(outdoor, env);
  try {
    const resp = await fetch(`${WU_ENDPOINT}?${query.toString()}`, {
      signal: AbortSignal.timeout(WU_TIMEOUT_MS),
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
