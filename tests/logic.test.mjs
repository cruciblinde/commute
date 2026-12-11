// Run: TZ=America/Toronto node --test tests/logic.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULTS, legMinutes, trainsFrom, morningTrip, commuteDay, morningList, eveningOptions, fmtTime,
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

test("morning: 7:50 train is on time (8:31), 8:10 is 1 min late (8:51)", () => {
  const day = commuteDay(tt, new Date(2026, 11, 11, 6, 0), S);
  assert.equal(day.iso, "2026-12-11");
  assert.equal(day.latest.train.trip, "b");
  assert.equal(t(day.latest.atWork), "8:31 am");
  const c = day.trips.find((x) => x.train.trip === "c");
  assert.equal(c.onTime, false);
  assert.equal(c.minutesSpare, -1);
  assert.equal(t(c.atWork), "8:51 am");
});

test("morning trip steps have the right times", () => {
  const [train] = trainsFrom(tt, new Date(2026, 11, 11, 7, 45), "southbound").filter((x) => x.trip === "b");
  const trip = morningTrip(train, S);
  assert.deepEqual(trip.steps.map((s) => t(s.time)), ["7:50 am", "7:59 am", "8:02 am", "8:24 am", "8:26 am", "8:31 am"]);
});

test("after the last on-time train, plan the next work day (skips the weekend)", () => {
  const day = commuteDay(tt, new Date(2026, 11, 11, 7, 55), S); // Friday 7:55, 7:50 has gone
  assert.equal(day.iso, "2026-12-14");
  assert.equal(morningList(day).length, 4);
});

test("arrive-by setting changes on-time status", () => {
  const day = commuteDay(tt, new Date(2026, 11, 11, 6, 0), { ...S, arriveBy: "09:10" });
  assert.equal(day.latest.train.trip, "d");
  const day2 = commuteDay(tt, new Date(2026, 11, 11, 6, 0), { ...S, officeMinutes: 25 });
  assert.equal(day2.latest.train.trip, "c"); // 8:19 + 25 = 8:44
});

test("evening: leave-by, backup, and after-midnight trains", () => {
  let o = eveningOptions(tt, new Date(2026, 11, 11, 16, 30), S);
  assert.equal(o[0].train.trip, "x");
  assert.equal(t(o[0].leaveWork), "4:40 pm");
  assert.equal(t(o[0].home), "5:22 pm");
  assert.equal(o[1].train.trip, "y");
  assert.deepEqual(o[0].steps.map((s) => t(s.time)), ["4:40 pm", "4:45 pm", "4:50 pm", "5:09 pm", "5:12 pm", "5:22 pm"]);
  // 4:41 pm: too late to leave for 5:12, so 5:27 becomes the main train
  o = eveningOptions(tt, new Date(2026, 11, 11, 16, 41), S);
  assert.equal(o[0].train.trip, "y");
  // 23:50: the 24:10 (12:10 am) train belongs to Friday's service day
  o = eveningOptions(tt, new Date(2026, 11, 11, 23, 30), S);
  assert.equal(o[0].train.trip, "z");
  assert.equal(o[0].train.departAt.getDate(), 12);
  assert.equal(t(o[0].train.departAt), "12:10 am");
  // and is still found at 00:05 on Saturday? leave-by 11:38 pm has passed -> next is Monday
  o = eveningOptions(tt, new Date(2026, 11, 12, 0, 5), S);
  assert.equal(o[0].train.serviceDate, "2026-12-14");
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
