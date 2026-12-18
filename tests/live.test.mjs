// Run: TZ=America/Toronto node --test tests/live.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { tripNumber, applyLive, liveText, liveEnabled, fetchLive } from "../live.js";
import { normalize } from "../worker/src/index.js";
import worker from "../worker/src/index.js";

// Sample shaped like the Metrolinx Open Data API's Stop/NextService response.
const NEXT = {
  Metadata: { TimeStamp: "2026-12-14 07:41:10", ErrorCode: "200", ErrorMessage: "OK" },
  NextService: { Lines: [
    { StopCode: "RU", LineCode: "BR", ServiceType: "T", DirectionCode: "S", ScheduledDepartureTime: "2026-12-14 07:50:00",
      ComputedDepartureTime: "2026-12-14 07:53:00", DepartureStatus: "", ScheduledPlatform: "2", ActualPlatform: "", TripNumber: "6108" },
    { StopCode: "RU", LineCode: "BR", ServiceType: "T", DirectionCode: "S", ScheduledDepartureTime: "2026-12-14 08:10:00",
      ComputedDepartureTime: "2026-12-14 08:10:00", TripNumber: "6808" },
    { StopCode: "RU", LineCode: "BR", ServiceType: "T", DirectionCode: "S", ScheduledDepartureTime: "2026-12-14 08:25:00",
      ComputedDepartureTime: "", TripNumber: "6908" },
    { StopCode: "RU", LineCode: "65", ServiceType: "B", ScheduledDepartureTime: "2026-12-14 07:55:00", TripNumber: "123" },
  ] },
};
const EXC = { Trip: [{ TripNumber: "6908", IsCancelled: "1", Stop: [] }] };

test("worker normalizes Metrolinx data to the app's format", () => {
  const t = normalize(NEXT, EXC, "RU");
  assert.equal(t.length, 3); // bus dropped
  assert.deepEqual(t[0], { trip: "6108", direction: "S", scheduled: "07:50", expected: "07:53", delayMin: 3, cancelled: false, platform: "2", status: "" });
  assert.equal(t[1].delayMin, 0);
  assert.equal(t[2].cancelled, true);
});

test("worker refuses requests without the access code and hides the key", async () => {
  const env = { ACCESS_CODE: "secret", METROLINX_KEY: "k" };
  let r = await worker.fetch(new Request("https://x.dev/live?stop=RU"), env, {});
  assert.equal(r.status, 401);
  r = await worker.fetch(new Request("https://x.dev/live?stop=XX", { headers: { "X-Access-Code": "secret" } }), env, {});
  assert.equal(r.status, 400);
});

test("worker end to end with a fake Metrolinx API", async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (u) => {
    calls.push(String(u));
    return new Response(JSON.stringify(String(u).includes("NextService") ? NEXT : EXC), { headers: { "Content-Type": "application/json" } });
  };
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  try {
    const env = { ACCESS_CODE: "secret", METROLINX_KEY: "my-key" };
    const r = await worker.fetch(new Request("https://x.dev/live?stop=RU", { headers: { "X-Access-Code": "secret", Origin: "https://cruciblinde.github.io" } }), env, { waitUntil() {} });
    const body = await r.json();
    assert.equal(r.status, 200);
    assert.equal(body.trains.length, 3);
    assert.equal(r.headers.get("Access-Control-Allow-Origin"), "https://cruciblinde.github.io");
    assert.ok(calls[0].includes("/Stop/NextService/RU?key=my-key"));
    assert.ok(!JSON.stringify(body).includes("my-key"));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("app matches live data to timetable trains by trip number", () => {
  assert.equal(tripNumber("20261214-BR-6108"), "6108");
  const plans = [{ train: { trip: "20261214-BR-6108" } }, { train: { trip: "20261214-BR-6608" } }];
  const out = applyLive(plans, { trains: normalize(NEXT, EXC, "RU") });
  assert.equal(out[0].live.delayMin, 3);
  assert.equal(out[1].live, undefined);
  assert.equal(liveText(out[0].live), "Live: 3 min late · expected 7:53 am");
  assert.equal(liveText({ delayMin: 0 }), "Live: on time");
  assert.equal(liveText({ cancelled: true }), "Cancelled");
});

test("live stays off unless switched on with a relay and code", async () => {
  assert.equal(liveEnabled({ liveOn: false, liveUrl: "u", liveCode: "c" }), false);
  assert.equal(liveEnabled({ liveOn: true, liveUrl: "", liveCode: "c" }), false);
  assert.equal(liveEnabled({ liveOn: true, liveUrl: "u", liveCode: "c" }), true);
  const fake = async (u, o) => new Response(JSON.stringify({ ok: true, trains: [], u, code: o.headers["X-Access-Code"] }));
  const r = await fetchLive({ liveUrl: "https://r.workers.dev/", liveCode: "c" }, "DW", fake);
  assert.equal(r.u, "https://r.workers.dev/live?stop=DW");
  assert.equal(r.code, "c");
});

test("worker /health reports key status without leaking it", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(NEXT));
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  try {
    const r = await worker.fetch(new Request("https://x.dev/health"), { METROLINX_KEY: "my-key", ACCESS_CODE: "s" }, { waitUntil() {} });
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.equal(body.lineCount, 4);
    assert.equal(body.barrie.length, 3);
    assert.ok(!JSON.stringify(body).includes("my-key"));
    const r2 = await worker.fetch(new Request("https://x.dev/health"), {}, { waitUntil() {} });
    assert.deepEqual(await r2.json(), { ok: false, hasKey: false, hasAccessCode: false });
  } finally { globalThis.fetch = realFetch; }
});
