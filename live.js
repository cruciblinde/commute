// Live times (optional, off by default). Talks to the private relay in worker/,
// which holds the Metrolinx key. Without a relay URL + access code this does nothing,
// so friends' copies stay schedule-only.
// Matching live entries to trains happens in logic.js (trainsOn).

export function liveEnabled(settings) {
  return Boolean(settings.liveOn && settings.liveUrl && settings.liveCode);
}

export async function fetchLive(settings, stop, fetchImpl = fetch) {
  const base = String(settings.liveUrl).replace(/\/+$/, "");
  // Give up after 10 s: on a weak underground signal a request can otherwise hang for good.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 10000);
  let res, body;
  try {
    res = await fetchImpl(`${base}/live?stop=${stop}`, {
      headers: { "X-Access-Code": settings.liveCode },
      cache: "no-store",
      signal: abort.signal,
    });
    body = await res.json();
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok || !body.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body; // { stop, fetchedAt, trains: [...] }
}
