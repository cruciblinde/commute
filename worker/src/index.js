// Commute live relay: a tiny Cloudflare Worker (free plan) that keeps the Metrolinx
// Open Data API key secret and returns live Barrie line times for Rutherford / Downsview Park.
//
// Secrets (set in the Cloudflare dashboard, never in this repo):
//   METROLINX_KEY  – the key Metrolinx emails you
//   ACCESS_CODE    – any password you choose; only apps that send it get live data
//
// GET /live?stop=RU   (or stop=DW)   header: X-Access-Code: <ACCESS_CODE>
// -> { ok, stop, fetchedAt, trains: [{ trip, scheduled, expected, delayMin, cancelled, platform, status }] }
//
// Responses are cached for 30 s, so however often phones ask, Metrolinx sees at most
// ~2 calls a minute per station (well within fair use).

const API = "https://api.openmetrolinx.com/OpenDataAPI/api/V1";
const STOPS = new Set(["RU", "DW"]);
const LINE = "BR";
const ALLOWED_ORIGINS = ["https://cruciblinde.github.io", "http://localhost:8765"];
const CACHE_SECONDS = 30;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const cors = {
      "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      "Access-Control-Allow-Headers": "X-Access-Code",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Vary": "Origin",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const json = (body, status = 200, extra = {}) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...cors, ...extra } });

    // Public health check: proves the key works and shows the shape of Metrolinx's data.
    // Never returns the key or the access code. Cached like /live.
    if (url.pathname === "/health") return json(await health(env, ctx));
    if (url.pathname !== "/live") return json({ ok: false, error: "not found" }, 404);
    if (!env.ACCESS_CODE || request.headers.get("X-Access-Code") !== env.ACCESS_CODE)
      return json({ ok: false, error: "wrong access code" }, 401);
    const stop = (url.searchParams.get("stop") || "").toUpperCase();
    if (!STOPS.has(stop)) return json({ ok: false, error: "stop must be RU or DW" }, 400);
    if (!env.METROLINX_KEY) return json({ ok: false, error: "METROLINX_KEY not set" }, 500);

    // Shared 30-second cache (keyed without the access code).
    const cache = caches.default;
    const cacheKey = new Request(`https://cache.local/live/${stop}`);
    const hit = await cache.match(cacheKey);
    if (hit) return json(await hit.json(), 200, { "X-Cache": "HIT" });

    try {
      const [next, exc] = await Promise.all([
        getJSON(`${API}/Stop/NextService/${stop}?key=${encodeURIComponent(env.METROLINX_KEY)}`),
        getJSON(`${API}/ServiceUpdate/Exceptions/Train?key=${encodeURIComponent(env.METROLINX_KEY)}`).catch(() => null),
      ]);
      const body = { ok: true, stop, fetchedAt: new Date().toISOString(), trains: normalize(next, exc, stop) };
      ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(body), {
        headers: { "Content-Type": "application/json", "Cache-Control": `max-age=${CACHE_SECONDS}` },
      })));
      return json(body);
    } catch (e) {
      return json({ ok: false, error: String(e.message || e) }, 502);
    }
  },
};

async function health(env, ctx) {
  const out = { ok: false, hasKey: Boolean(env.METROLINX_KEY), hasAccessCode: Boolean(env.ACCESS_CODE) };
  if (!env.METROLINX_KEY) return out;
  const cache = caches.default;
  const cacheKey = new Request("https://cache.local/health");
  const hit = await cache.match(cacheKey);
  if (hit) return hit.json();
  try {
    const r = await fetch(`${API}/Stop/NextService/RU?key=${encodeURIComponent(env.METROLINX_KEY)}`, { headers: { Accept: "application/json" } });
    out.metrolinxStatus = r.status;
    const text = await r.text();
    let body = null;
    try { body = JSON.parse(text); } catch { out.notJson = text.slice(0, 200).replaceAll(env.METROLINX_KEY, "***"); }
    if (body) {
      out.topKeys = Object.keys(body);
      out.metadata = body.Metadata || null;
      const lines = body?.NextService?.Lines || [];
      out.lineCount = lines.length;
      out.firstLineFields = lines[0] ? Object.keys(lines[0]) : [];
      out.firstLine = lines[0] || null;
      out.barrie = normalize(body, null, "RU").slice(0, 3);
      out.ok = r.ok && out.barrie.length > 0;
    }
  } catch (e) {
    out.error = String(e.message || e);
  }
  ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(out), { headers: { "Cache-Control": `max-age=${CACHE_SECONDS}` } })));
  return out;
}

async function getJSON(u) {
  const r = await fetch(u, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`Metrolinx API ${r.status}`);
  return r.json();
}

// "2026-12-14 07:53:00" -> "07:53"
const hm = (s) => (s && /\d{2}:\d{2}/.exec(s) || [""])[0];
const minutesBetween = (a, b) => {
  const t = (s) => Date.parse(String(s).replace(" ", "T"));
  const d = (t(b) - t(a)) / 60000;
  return Number.isFinite(d) ? Math.round(d) : 0;
};

// Turn Metrolinx's responses into the small format the app uses.
// Field names follow the Open Data API spec; this is the one place to adjust if they differ.
export function normalize(next, exc, stop) {
  const lines = next?.NextService?.Lines || [];
  const cancelledTrips = new Set();
  for (const t of exc?.Trip || []) {
    const stopCancelled = (t.Stop || []).some((s) => s.Code === stop && String(s.IsCancelled) === "1");
    if (String(t.IsCancelled) === "1" || stopCancelled) cancelledTrips.add(String(t.TripNumber));
  }
  return lines
    .filter((l) => l.LineCode === LINE && (!l.ServiceType || l.ServiceType === "T"))
    .map((l) => {
      const scheduled = l.ScheduledDepartureTime;
      const expected = l.ComputedDepartureTime || scheduled;
      const trip = String(l.TripNumber || "");
      return {
        trip,
        direction: l.DirectionCode || "",
        scheduled: hm(scheduled),
        expected: hm(expected),
        delayMin: minutesBetween(scheduled, expected),
        cancelled: cancelledTrips.has(trip) || /cancel/i.test(l.DepartureStatus || ""),
        platform: l.ActualPlatform || l.ScheduledPlatform || "",
        status: l.DepartureStatus || "",
      };
    });
}
