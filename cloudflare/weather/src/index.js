import { RoomDO } from "./room.js";
import { TZ, bytesToHex, jsonResponse, timingSafeEqual } from "./util.js";

export { RoomDO };

const MAX_BATCH = 100;
const MAX_BODY_BYTES = 128 * 1024;
const MIN_OBSERVED_AT = 946684800; // 2000-01-01
const MAX_CLOCK_SKEW_S = 600;

function roomStub(env, isPublic) {
  const id = env.ROOM.idFromName(isPublic ? "public" : "private");
  return env.ROOM.get(id);
}

function resolveHost(env, url) {
  const host = url.hostname.toLowerCase();
  const publicHost = String(env.PUBLIC_HOST || "weather.bosscher.ch").toLowerCase();
  const privateHost = String(env.PRIVATE_HOST || "smart-home.bosscher.ch").toLowerCase();
  if (host === publicHost) return { kind: "public", isPublic: true };
  if (host === privateHost) return { kind: "private", isPublic: false };
  return null;
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return bytesToHex(sig);
}

function numOrNull(value, min, max) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

function normalizeData(source, data) {
  const out = {};
  if (source === "outdoor") {
    if (data.id != null) {
      out.id = typeof data.id === "number" && Number.isFinite(data.id) ? data.id : String(data.id).slice(0, 32);
    }
    out.temp_C = numOrNull(data.temp_C, -50, 60);
    out.humidity = numOrNull(data.humidity, 0, 100);
    if (out.temp_C == null || out.humidity == null) return { error: "outdoor temp/humidity missing or invalid" };
    out.wind_avg_km_h = numOrNull(data.wind_avg_km_h, 0, 250);
    out.wind_gust_km_h = numOrNull(data.wind_gust_km_h, 0, 300);
    out.wind_dir_deg = numOrNull(data.wind_dir_deg, 0, 360);
    out.rain_mm = numOrNull(data.rain_mm, 0, 10000);
    out.rain_delta = numOrNull(data.rain_delta, 0, 1000);
    out.uvi = numOrNull(data.uvi, 0, 30);
    out.light_lux = numOrNull(data.light_lux, 0, 200000);
    if (data.battery_ok != null) {
      const b = data.battery_ok === true ? 1 : data.battery_ok === false ? 0 : Number(data.battery_ok);
      out.battery_ok = b === 0 || b === 1 ? b : null;
    } else {
      out.battery_ok = null;
    }
    out.rssi = numOrNull(data.rssi, -200, 200);
    out.snr = numOrNull(data.snr, -200, 200);
    return { data: out };
  }
  const mac = typeof data.mac === "string" ? data.mac.toUpperCase().trim() : "";
  if (!/^[0-9A-F]{2}(:[0-9A-F]{2}){5,7}$/.test(mac)) return { error: "indoor mac invalid" };
  out.mac = mac;
  out.name = typeof data.name === "string" ? data.name.slice(0, 64) : mac;
  out.temp_C = numOrNull(data.temp_C, -50, 80);
  out.humidity = numOrNull(data.humidity, 0, 100);
  out.battery = numOrNull(data.battery, 0, 100);
  out.rssi = numOrNull(data.rssi, -200, 200);
  out.pressure_hpa = numOrNull(data.pressure_hpa, 300, 1100);
  out.light_lux = numOrNull(data.light_lux, 0, 200000);
  out.uvi = numOrNull(data.uvi, 0, 30);
  return { data: out };
}

function validateEvent(raw, nowSec) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "event must be an object" };
  const eventId = raw.event_id;
  if (typeof eventId !== "string" || !/^[A-Za-z0-9_.:-]{1,160}$/.test(eventId)) {
    return { error: "event_id invalid" };
  }
  if (raw.source !== "outdoor" && raw.source !== "indoor") {
    return { error: "source must be outdoor or indoor" };
  }
  const observedAt = Number(raw.observed_at);
  if (
    !Number.isInteger(observedAt) ||
    observedAt < MIN_OBSERVED_AT ||
    observedAt > nowSec + MAX_CLOCK_SKEW_S
  ) {
    return { error: "observed_at invalid" };
  }
  const data = raw.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return { error: "data must be an object" };
  const normalized = normalizeData(raw.source, data);
  if (normalized.error) return { error: normalized.error };
  // Indoor data is private unless the trusted collector explicitly marks it
  // public (the "North side (indoor)" readings on the public weather page).
  const visibility = raw.source === "indoor" ? (raw.visibility === "public" ? "public" : "private") : "public";
  const schemaVersion = Number.isInteger(raw.schema_version) ? raw.schema_version : 1;
  if (schemaVersion < 1 || schemaVersion > 10) return { error: "schema_version invalid" };
  return {
    event: {
      event_id: eventId,
      source: raw.source,
      visibility,
      observed_at: observedAt,
      schema_version: schemaVersion,
      data: normalized.data,
    },
  };
}

async function readBodyLimited(request, limit) {
  const declared = Number(request.headers.get("content-length") || -1);
  if (Number.isFinite(declared) && declared > limit) return { error: "body too large", status: 413 };
  if (!request.body) return { text: "" };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
      return { error: "body too large", status: 413 };
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(out) };
}

let jwksCache = { url: "", expires: 0, keys: new Map() };

async function getAccessKey(teamDomain, kid) {
  const url = `https://${teamDomain}/cdn-cgi/access/certs`;
  const now = Date.now();
  if (jwksCache.url !== url || jwksCache.expires <= now || !jwksCache.keys.size) {
    const resp = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) throw new Error(`access certs ${resp.status}`);
    const j = await resp.json();
    const keys = new Map();
    for (const key of j.keys || []) {
      if (key && key.kid) keys.set(key.kid, key);
    }
    if (!keys.size) throw new Error("access certs empty");
    jwksCache = { url, expires: now + 3600_000, keys };
  }
  return jwksCache.keys.get(kid) || null;
}

function b64urlBytes(s) {
  const padded = s + "=".repeat((4 - (s.length % 4)) % 4);
  return Uint8Array.from(atob(padded.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}

async function verifyAccessJwt(request, env) {
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return false;
  const team = String(env.ACCESS_TEAM_DOMAIN || "").trim();
  const aud = String(env.ACCESS_AUD || "").trim();
  if (!team || !aud) return false;
  try {
    const [hdrB64, payB64, sigB64] = token.split(".");
    if (!hdrB64 || !payB64 || !sigB64) return false;
    const header = JSON.parse(new TextDecoder().decode(b64urlBytes(hdrB64)));
    const payload = JSON.parse(new TextDecoder().decode(b64urlBytes(payB64)));
    if (header.alg !== "RS256" || !header.kid) return false;
    const jwk = await getAccessKey(team, header.kid);
    if (!jwk) return false;
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      b64urlBytes(sigB64),
      new TextEncoder().encode(`${hdrB64}.${payB64}`)
    );
    if (!ok) return false;
    const now = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp <= now - 30) return false;
    if (payload.nbf && payload.nbf > now + 30) return false;
    if (payload.iss !== `https://${team}`) return false;
    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    return audiences.includes(aud);
  } catch (err) {
    console.error("access jwt verification failed", String(err));
    return false;
  }
}

async function handleIngest(request, env) {
  if (request.method !== "POST") return jsonResponse({ error: "method not allowed" }, 405);
  const secret = env.INGEST_SECRET;
  if (!secret) return jsonResponse({ error: "ingest not configured" }, 500);
  const tsHeader = request.headers.get("X-Weather-Timestamp") || "";
  const sigHeader = request.headers.get("X-Weather-Signature") || "";
  const nowSec = Math.floor(Date.now() / 1000);
  const tsNum = Number(tsHeader);
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > 300) {
    return jsonResponse({ error: "stale timestamp" }, 401);
  }
  const read = await readBodyLimited(request, MAX_BODY_BYTES);
  if (read.error) return jsonResponse({ error: read.error }, read.status);
  const bodyText = read.text;
  const expected = await hmacHex(secret, `${tsHeader}.${bodyText}`);
  if (!timingSafeEqual(expected, sigHeader.toLowerCase())) {
    return jsonResponse({ error: "bad signature" }, 401);
  }
  let body;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return jsonResponse({ error: "bad json" }, 400);
  }
  const rawEvents = Array.isArray(body?.events) ? body.events : [body];
  if (!rawEvents.length || rawEvents.length > MAX_BATCH) {
    return jsonResponse({ error: `batch must contain 1-${MAX_BATCH} events` }, 400);
  }
  const events = [];
  for (const raw of rawEvents) {
    const checked = validateEvent(raw, nowSec);
    if (checked.error) return jsonResponse({ error: checked.error }, 400);
    events.push(checked.event);
  }
  const receivedAt = nowSec;
  const statements = events.map((ev) =>
    env.DB.prepare(
      `INSERT OR IGNORE INTO events
         (event_id, visibility, source, observed_at, received_at, schema_version, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      ev.event_id,
      ev.visibility,
      ev.source,
      ev.observed_at,
      receivedAt,
      ev.schema_version,
      JSON.stringify(ev.data)
    )
  );
  const placeholders = events.map(() => "?").join(",");
  statements.push(
    env.DB.prepare(
      `SELECT seq, event_id, visibility, source, observed_at, received_at, payload
       FROM events WHERE event_id IN (${placeholders})`
    ).bind(...events.map((e) => e.event_id))
  );
  const results = await env.DB.batch(statements);
  const rows = results[results.length - 1]?.results || [];
  const byId = new Map(rows.map((r) => [r.event_id, r]));
  const created = [];
  const seen = new Set();
  for (const ev of events) {
    const row = byId.get(ev.event_id);
    if (!row || seen.has(row.seq)) continue;
    seen.add(row.seq);
    created.push({
      seq: row.seq,
      event_id: row.event_id,
      visibility: row.visibility,
      source: row.source,
      observed_at: row.observed_at,
      received_at: row.received_at,
      data: row.payload,
    });
  }
  if (created.length) {
    const publicEvents = created.filter((e) => e.visibility === "public");
    const privateEvents = created;
    const notifications = [];
    if (publicEvents.length) {
      notifications.push(
        roomStub(env, true).fetch("https://room/apply", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ events: publicEvents }),
        })
      );
    }
    notifications.push(
      roomStub(env, false).fetch("https://room/apply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ events: privateEvents }),
      })
    );
    try {
      const responses = await Promise.all(notifications);
      if (responses.some((r) => !r.ok)) throw new Error("room apply non-2xx");
    } catch (err) {
      console.error("room apply failed", String(err));
      return jsonResponse({ ok: false, error: "live update failed; retry" }, 502);
    }
  }
  return jsonResponse({
    ok: true,
    count: created.length,
    event_ids: events.map((e) => e.event_id),
    seqs: created.map((e) => e.seq),
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const hostKind = resolveHost(env, url);
    if (!hostKind) return new Response("Not found", { status: 404 });
    const isPublic = hostKind.isPublic;

    if (path === "/api/health" || path === "/healthz") {
      return new Response("ok", { status: 200, headers: { "content-type": "text/plain" } });
    }
    if (!isPublic && !(await verifyAccessJwt(request, env))) {
      return jsonResponse({ error: "forbidden" }, 403);
    }
    if (path === "/api/ingest") {
      if (!isPublic) return jsonResponse({ error: "not found" }, 404);
      return handleIngest(request, env);
    }
    if (path === "/api/config") {
      const lat = isPublic
        ? env.PUBLIC_LOCATION_LAT
        : env.PRIVATE_LOCATION_LAT || env.PUBLIC_LOCATION_LAT;
      const lon = isPublic
        ? env.PUBLIC_LOCATION_LON
        : env.PRIVATE_LOCATION_LON || env.PUBLIC_LOCATION_LON;
      return jsonResponse({
        public: isPublic,
        lat: Number(lat),
        lon: Number(lon),
        timezone: TZ,
      });
    }
    if (path === "/api/summary") {
      const upstream = await roomStub(env, isPublic).fetch("https://room/summary");
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }
    if (path === "/api/history") {
      const qs = url.search;
      const upstream = await roomStub(env, isPublic).fetch(`https://room/history${qs}`);
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }
    if (path === "/ws") {
      const origin = request.headers.get("Origin");
      if (!origin || origin !== url.origin) {
        return jsonResponse({ error: "forbidden origin" }, 403);
      }
      return roomStub(env, isPublic).fetch("https://room/ws", request);
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Not found", { status: 404 });
  },
};
