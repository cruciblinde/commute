// Run: TZ=America/Toronto node --test tests/logic.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULTS, legMinutes, trainsFrom, morningTrip, morningLeaveAt, morningArriveBy,
  eveningLeaveAt, eveningArriveBy, eveningMinutes, fmtTime, fmtCountdown, shiftDay,
  slackMinutes, comfort, departuresFrom, trainUnderway, unusualWeekday,
} from "../logic.js";

const tt = {
  days: { "2026-12-11": "W", "2026-12-12": "E", "2026-12-14": "W" },
  schedules: {
    W: {
      southbound: [
        { depart: "07:30", arrive: "07:39", trip: "a" },
        { depart: "07:50", arrive: "07:59", trip: "b" },
        { depart: "08:10", arrive: "08:19", trip: "c" },
        { depart: "08:25", arrive: "08:34", trip: "d" },
      ],
      northbound: [
        { depart: "17:12", arrive: "17:22", trip: "x" },
        { depart: "17:27", arrive: "17:37", trip: "y" },
        { depart: "24:10", arrive: "24:20", trip: "z" },
      ],
    },
    E: { southbound: [{ depart: "15:17", arrive: "15:26", trip: "e" }], northbound: [] },
  },
};
const S = { ...DEFAULTS };
const t = (s) => fmtTime(s).text;

test("leg split always adds up to the total", () => {
  for (const total of [10, 20, 25, 32, 33, 40, 60]) {
    const l = legMinutes(total);
    assert.equal(Object.values(l).reduce((a, b) => a + b, 0), total, `total ${total}`);
  }
  assert.deepEqual(legMinutes(32), { walkToSubway: 3, line1: 19, transfer: 3, line2: 2, walkToWork: 5 });
});

test("defaults match Troy's timings", () => {
  assert.equal(S.bufferMinutes, 2);
  assert.equal(S.homeToTrain, 20);
  assert.equal(eveningMinutes(S), 43);
});

test("morning trip: leave home, platform buffer, work arrival", () => {
  const train = trainsFrom(tt, new Date(2026, 11, 11, 6, 0), "southbound").find((x) => x.trip === "b");
  const p = morningTrip(train, S);
  assert.equal(t(p.platform), "7:48 am");   // 7:50 - 2 min buffer
  assert.equal(t(p.leave), "7:28 am");      // 7:48 - 20 min
  assert.equal(t(p.atWork), "8:31 am");
  assert.equal(p.onTime, true);
  assert.deepEqual(p.steps.map((s) => t(s.time)),
    ["7:28 am", "7:48 am", "7:50 am", "7:59 am", "8:02 am", "8:24 am", "8:26 am", "8:31 am"]);
});

test("morning leave-at: only that day's trains you can still reach from home", () => {
  // leaving home at 7:10: the 7:30 needs you out by 7:08, so first is 7:50
  let plans = morningLeaveAt(tt, "2026-12-11", new Date(2026, 11, 11, 7, 10), S, 5);
  assert.deepEqual(plans.map((p) => p.train.trip), ["b", "c", "d"]);
  assert.equal(plans[1].onTime, false);
  assert.equal(plans[1].minutesSpare, -1);
  // after Friday's trains are gone: nothing (no Saturday trains mixed in)
  assert.deepEqual(morningLeaveAt(tt, "2026-12-11", new Date(2026, 11, 11, 9, 0), S, 5), []);
  // whole day (another date): from the first train
  plans = morningLeaveAt(tt, "2026-12-14", null, S, 5);
  assert.deepEqual(plans.map((p) => p.train.trip), ["a", "b", "c", "d"]);
});

test("morning arrive-by: latest train first, then earlier ones", () => {
  const six = new Date(2026, 11, 11, 6, 0);
  assert.deepEqual(morningArriveBy(tt, "2026-12-11", six, "08:50", S, 5).map((p) => p.train.trip), ["b", "a"]);
  assert.deepEqual(morningArriveBy(tt, "2026-12-11", six, "09:10", S, 5).map((p) => p.train.trip), ["d", "c", "b", "a"]);
  // Friday 7:40: too late to leave for the 7:50 (out by 7:28): only the 7:30? no, it's gone too
  assert.deepEqual(morningArriveBy(tt, "2026-12-11", new Date(2026, 11, 11, 7, 40), "08:50", S, 5), []);
  // planning Monday from Friday evening
  assert.equal(morningArriveBy(tt, "2026-12-14", new Date(2026, 11, 11, 20, 0), "08:50", S, 5)[0].train.trip, "b");
});

test("evening leave-now uses 10 + 30 + 3 and the 2 min buffer", () => {
  const D = "2026-12-11";
  // Leave 4:20: on Line 1 4:30, Downsview 5:00, platform 5:03; 5:12 earliest 5:10 -> 7 min spare
  let o = eveningLeaveAt(tt, D, new Date(2026, 11, 11, 16, 20), S);
  assert.equal(o[0].train.trip, "x");
  assert.equal(t(o[0].leave), "4:20 pm");
  assert.equal(t(o[0].latestLeave), "4:27 pm"); // 5:12 - 2 - 43
  assert.equal(o[0].spare, 7);
  assert.deepEqual(o[0].steps.map((s) => t(s.time)), ["4:20 pm", "4:30 pm", "5:00 pm", "5:03 pm", "5:12 pm", "5:22 pm"]);
  assert.equal(o[1].train.trip, "y");
  assert.equal(t(o[1].leave), "4:42 pm"); // later rows show their latest leave time
  // Leave 4:28: 1 min past the latest for 5:12 -> 5:27 train
  o = eveningLeaveAt(tt, D, new Date(2026, 11, 11, 16, 28), S);
  assert.equal(o[0].train.trip, "y");
  // late night: the 24:10 (12:10 am) train belongs to Friday's service day
  o = eveningLeaveAt(tt, D, new Date(2026, 11, 11, 23, 0), S);
  assert.equal(o[0].train.trip, "z");
  assert.equal(t(o[0].train.departAt), "12:10 am");
  // whole day: first train timed from its latest leave time
  o = eveningLeaveAt(tt, "2026-12-14", null, S);
  assert.equal(t(o[0].leave), "4:27 pm");
});

test("evening arrive-by", () => {
  const three = new Date(2026, 11, 11, 15, 0);
  const r = eveningArriveBy(tt, "2026-12-11", three, "17:30", S, 5);
  assert.deepEqual(r.map((p) => p.train.trip), ["x"]);
  assert.equal(t(r[0].leave), "4:27 pm");
  assert.deepEqual(eveningArriveBy(tt, "2026-12-11", three, "18:00", S, 5).map((p) => p.train.trip), ["y", "x"]);
});

test("buffer setting of 0 plans to the scheduled minute", () => {
  const o = eveningLeaveAt(tt, "2026-12-11", new Date(2026, 11, 11, 16, 29), { ...S, bufferMinutes: 0 });
  assert.equal(o[0].train.trip, "x"); // 4:29 + 43 = 5:12
});

test("shiftDay skips days without trains", () => {
  assert.equal(shiftDay(tt, "2026-12-12", 1), "2026-12-14");
  assert.equal(shiftDay(tt, "2026-12-14", -1), "2026-12-12");
  assert.equal(shiftDay(tt, "2026-12-14", 1), null);
});

test("real timetable.json loads and has weekday trains", () => {
  const real = JSON.parse(readFileSync(new URL("../timetable.json", import.meta.url)));
  assert.equal(real.format, "commute-timetable");
  assert.equal(real.version, 1);
  for (const [iso, key] of Object.entries(real.days)) {
    assert.ok(real.schedules[key], iso);
    for (const dir of ["southbound", "northbound"]) {
      for (const tr of real.schedules[key][dir]) {
        assert.match(tr.depart, /^\d{2}:\d{2}$/);
        const dur = (s) => +s.slice(0, 2) * 60 + +s.slice(3);
        const ride = dur(tr.arrive) - dur(tr.depart);
        assert.ok(ride >= 5 && ride <= 20, `${iso} ${dir} ${tr.depart}->${tr.arrive}`);
      }
    }
  }
});

test("slack: leaving at 3:37 for the 4:46 is calm, with 24 minutes to spare", () => {
  const real = { days: { "2026-12-23": "H" }, schedules: { H: { southbound: [], northbound: [
    { depart: "16:12", arrive: "16:22", trip: "a" }, { depart: "16:46", arrive: "16:56", trip: "b" }] } } };
  const from = new Date(2026, 11, 23, 15, 37);
  const [p] = eveningLeaveAt(real, "2026-12-23", from, S);
  assert.equal(p.train.trip, "b"); // 4:12 can't be reached
  assert.equal(t(p.latestLeave), "4:01 pm");
  assert.equal(slackMinutes(p, from), 24);
  assert.deepEqual([0, 2, 3, 9, 10, 60].map(comfort), ["tight", "tight", "fine", "fine", "calm", "calm"]);
});

test("after midnight, last night's late trains still count as today's", () => {
  const n = new Date(2026, 11, 12, 0, 5); // Friday night, 12:05 am Saturday
  assert.deepEqual(departuresFrom(tt, "2026-12-12", "northbound", n).map((x) => x.trip).slice(0, 1), ["z"]);
  assert.equal(eveningLeaveAt(tt, "2026-12-12", new Date(2026, 11, 11, 23, 20), S).some((p) => p.train.trip === "z"), false);
  assert.equal(eveningLeaveAt(tt, "2026-12-12", n, { ...S, eveLine1: 0, eveToStGeorge: 0, eveBoard: 0 })[0].train.trip, "z");
});

test("station view: trains still to come, and the one on the way", () => {
  const n = new Date(2026, 11, 11, 17, 15);
  assert.deepEqual(departuresFrom(tt, "2026-12-11", "northbound", n).map((x) => x.trip), ["y", "z"]);
  assert.equal(trainUnderway(tt, "2026-12-11", "northbound", n).trip, "x");
  assert.equal(trainUnderway(tt, "2026-12-11", "northbound", new Date(2026, 11, 11, 17, 22)), null);
});

test("holiday service on a weekday is flagged, weekends and usual days are not", () => {
  const two = { days: { "2026-12-28": "E", "2026-12-29": "W", "2026-12-30": "W", "2027-01-02": "E" }, schedules: {
    W: tt.schedules.W, E: { southbound: tt.schedules.W.southbound.slice(0, 1), northbound: [] } } };
  assert.deepEqual(unusualWeekday(two, "2026-12-28", "southbound"), { trains: 1, usual: 4 });
  assert.equal(unusualWeekday(two, "2026-12-29", "southbound"), null);
  assert.equal(unusualWeekday(two, "2027-01-02", "southbound"), null);
});

test("countdowns round down", () => {
  assert.equal(fmtCountdown(new Date(2026, 0, 1, 9, 10, 0), new Date(2026, 0, 1, 9, 0, 40)), "in 9 min");
});
