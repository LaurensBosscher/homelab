import { RoomDO } from "./room.js";
import { TZ, bytesToHex, jsonResponse, timingSafeEqual } from "./util.js";

export { RoomDO };

const MAX_BATCH = 100;

function roomStub(env, isPublic) {
  const id = env.ROOM.idFromName(isPublic ? "public" : "private");
  return env.ROOM.get(id);
}

function isPublicHost(env, url) {
  return url.hostname.toLowerCase() === String(env.PUBLIC_HOST || "weather.bosscher.ch").toLowerCase();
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

function validateEvent(raw) {
  if (!raw || typeof raw !== "object") return { error: "event must be an object" };
  const eventId = raw.event_id;
  if (typeof eventId !== "string" || eventId.length < 1 || eventId.length > 160) {
    return { error: "event_id required" };
  }
  if (raw.source !== "outdoor" && raw.source !== "indoor") {
    return { error: "source must be outdoor or indoor" };
  }
  const observedAt = Number(raw.observed_at);
  if (!Number.isFinite(observedAt) || observedAt <= 0) return { error: "observed_at invalid" };
  const data = raw.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return { error: "data must be an object" };
  const visibility = raw.source === "indoor" ? "private" : "public";
  const schemaVersion = Number.isInteger(raw.schema_version) ? raw.schema_version : 1;
  return {
    event: {
      event_id: eventId,
      source: raw.source,
      visibility,
      observed_at: Math.floor(observedAt),
      schema_version: schemaVersion,
      data,
    },
  };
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
  const bodyText = await request.text();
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
  const rawEvents = Array.isArray(body.events) ? body.events : [body];
  if (!rawEvents.length || rawEvents.length > MAX_BATCH) {
    return jsonResponse({ error: `batch must contain 1-${MAX_BATCH} events` }, 400);
  }
  const events = [];
  for (const raw of rawEvents) {
    const checked = validateEvent(raw);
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
  if (!created.length) return jsonResponse({ ok: true, count: 0 });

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
    await Promise.all(notifications);
  } catch (err) {
    console.error("room apply failed", String(err));
    return jsonResponse({ ok: false, error: "live update failed; retry" }, 502);
  }
  return jsonResponse({ ok: true, count: created.length, seqs: created.map((e) => e.seq) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const isPublic = isPublicHost(env, url);

    if (path === "/api/health" || path === "/healthz") {
      return new Response("ok", { status: 200, headers: { "content-type": "text/plain" } });
    }
    if (path === "/api/ingest") return handleIngest(request, env);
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
    if (path === "/api/latest") {
      const upstream = await roomStub(env, isPublic).fetch("https://room/latest");
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }
    if (path === "/ws") {
      return roomStub(env, isPublic).fetch("https://room/ws", request);
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Not found", { status: 404 });
  },
};
