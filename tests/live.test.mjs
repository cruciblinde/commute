// Run: TZ=America/Toronto node --test tests/live.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { liveEnabled, fetchLive } from "../live.js";
import { DEFAULTS, trainsOn, morningLeaveAt, eveningLeaveAt, fmtTime } from "../logic.js";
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

const tt = {
  days: { "2026-12-13": "W", "2026-12-14": "W" },
  schedules: { W: {
    southbound: [
      { depart: "07:50", arrive: "07:59", trip: "20261214-BR-6108" },
      { depart: "08:10", arrive: "08:19", trip: "20261214-BR-6808" },
      { depart: "08:25", arrive: "08:34", trip: "20261214-BR-6908" },
      { depart: "09:19", arrive: "09:28", trip: "20261214-BR-6608" },
    ],
    northbound: [
      { depart: "17:12", arrive: "17:22", trip: "20261214-BR-6325" },
      { depart: "17:27", arrive: "17:37", trip: "20261214-BR-6627" },
    ],
  } },
};
const D = "2026-12-14";
const at = (h, m) => new Date(2026, 11, 14, h, m);
const text = (d) => fmtTime(d).text;
const liveAt = (h, m, trains) => ({ fetchedAt: at(h, m).toISOString(), trains });

test("live data is matched to timetable trains by trip number, for today only", () => {
  const live = liveAt(7, 41, normalize(NEXT, EXC, "RU"));
  const [a, b, c, d] = trainsOn(tt, D, "southbound", live);
  assert.equal(a.delayMin, 3);
  assert.equal(text(a.leavesAt), "7:53 am");
  assert.equal(text(a.reachesAt), "8:02 am");
  assert.equal(b.delayMin, 0);
  assert.equal(c.cancelled, true);
  assert.equal(d.live, null);
  // trip numbers repeat daily: yesterday's 6108 must not pick up today's delay
  assert.equal(trainsOn(tt, "2026-12-13", "southbound", live)[0].live, null);
});

test("a late train moves your arrival at work, but not when to leave home", () => {
  const live = liveAt(7, 10, [{ trip: "6108", delayMin: 25, cancelled: false }]);
  const [p] = morningLeaveAt(tt, D, at(7, 10), DEFAULTS, 5, live);
  assert.equal(text(p.latestLeave), "7:28 am");
  assert.equal(text(p.atWork), "8:56 am");
  assert.equal(p.onTime, false);
});

test("a train running early makes you leave earlier, and drops out if you can't make it", () => {
  const live = liveAt(16, 0, [{ trip: "6325", delayMin: -4, cancelled: false }]);
  assert.equal(text(eveningLeaveAt(tt, D, at(16, 20), DEFAULTS, 5, live)[0].latestLeave), "4:23 pm");
  assert.equal(text(eveningLeaveAt(tt, D, at(16, 25), DEFAULTS, 5, live)[0].train.departAt), "5:27 pm");
});

test("a cancelled train isn't the one your trip is timed for", () => {
  const live = liveAt(16, 0, [{ trip: "6325", delayMin: 0, cancelled: true }]);
  const [x, y] = eveningLeaveAt(tt, D, at(16, 20), DEFAULTS, 5, live);
  assert.equal(x.train.cancelled, true);
  assert.equal(text(y.leave), "4:20 pm");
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
