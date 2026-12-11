// Live times (optional, off by default). Talks to the private relay in worker/,
// which holds the Metrolinx key. Without a relay URL + access code this does nothing,
// so friends' copies stay schedule-only.

// GTFS trip ids look like "20261214-BR-6108"; Metrolinx's live data uses the trip number "6108".
export function tripNumber(gtfsTripId) {
  const m = /(\d+)$/.exec(String(gtfsTripId || ""));
  return m ? m[1] : "";
}

export function liveEnabled(settings) {
  return Boolean(settings.liveOn && settings.liveUrl && settings.liveCode);
}

export async function fetchLive(settings, stop, fetchImpl = fetch) {
  const base = String(settings.liveUrl).replace(/\/+$/, "");
  const res = await fetchImpl(`${base}/live?stop=${stop}`, {
    headers: { "X-Access-Code": settings.liveCode },
    cache: "no-store",
  });
  const body = await res.json();
  if (!res.ok || !body.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body; // { stop, fetchedAt, trains: [...] }
}

// Attach live info to plans whose train is in the live list (matched by trip number).
// Plans keep their scheduled leave-by times: if a train runs late you just wait;
// we never tell you to leave later on the strength of a delay that might shrink.
export function applyLive(plans, live) {
  if (!live) return plans;
  const byTrip = new Map(live.trains.map((t) => [t.trip, t]));
  return plans.map((p) => {
    const l = byTrip.get(tripNumber(p.train.trip));
    return l ? { ...p, live: l } : p;
  });
}

// Short text for a card, e.g. "Live: 3 min late, expected 7:53" / "Live: on time" / "Cancelled".
const twelve = (hhmm) => {
  const [h, m] = String(hhmm).split(":").map(Number);
  if (!Number.isFinite(h)) return hhmm;
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 || h >= 24 ? "am" : "pm"}`;
};

export function liveText(l) {
  if (!l) return "";
  if (l.cancelled) return "Cancelled";
  if (l.delayMin >= 1) return `Live: ${l.delayMin} min late · expected ${twelve(l.expected)}`;
  if (l.delayMin <= -1) return `Live: ${-l.delayMin} min early · expected ${twelve(l.expected)}`;
  return "Live: on time";
}
