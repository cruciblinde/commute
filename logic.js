// Pure trip-planning logic (no DOM), shared by the app and the tests.
// All times are handled in the phone's local time zone, which for this app is Toronto.

export const DEFAULTS = {
  arriveBy: "08:50",      // be at work by (default "Arrive by" target in the morning)
  homeArriveBy: "18:30",  // default "Arrive by" target at Rutherford in the evening
  bufferMinutes: 2,       // plan around the train leaving this much before its scheduled time
  // morning
  homeToTrain: 20,        // leave home -> on the Rutherford platform (drive, park, walk)
  officeMinutes: 32,      // Downsview Park -> office door (Line 1, St George transfer, Line 2, walk)
  // evening, leaving the office
  eveToStGeorge: 10,      // office door -> on Line 1 at St George (walk, Line 2 west, transfer)
  eveLine1: 30,           // Line 1 north, St George -> Downsview Park
  eveBoard: 3,            // Downsview Park: stairs up to the GO platform
  workDays: [1, 2, 3, 4, 5], // Mon..Fri (0 = Sunday)
  // live times (optional; needs your own relay, see worker/README.md)
  liveOn: false,
  liveUrl: "",
  liveCode: "",
};

// Split the Downsview Park <-> office total into the legs of the trip.
// Base split adds up to 32 minutes; other totals are scaled to match.
const MORNING_LEGS = [
  { key: "walkToSubway", base: 3 },  // GO platform -> Line 1 platform at Downsview Park
  { key: "line1", base: 19 },        // Line 1 south, Downsview Park -> St George (11 stops)
  { key: "transfer", base: 3 },      // St George: Line 1 -> Line 2
  { key: "line2", base: 2 },         // Line 2 east, St George -> Bloor-Yonge (1 stop)
  { key: "walkToWork", base: 5 },    // Bloor-Yonge -> 2 Bloor St W
];

export function legMinutes(total) {
  const baseTotal = MORNING_LEGS.reduce((s, l) => s + l.base, 0);
  const out = {};
  let used = 0;
  for (const l of MORNING_LEGS) {
    out[l.key] = Math.max(l.key === "line2" ? 1 : 0, Math.round((l.base * total) / baseTotal));
    used += out[l.key];
  }
  out.line1 = Math.max(1, out.line1 + (total - used)); // absorb rounding on the longest leg
  return out;
}

export function toMinutes(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function isoDate(d) {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0"), day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function dateFromIso(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function addMinutes(date, mins) {
  return new Date(date.getTime() + mins * 60000);
}

// A clock time on a service day. GTFS-style hours >= 24 roll into the next calendar day.
function at(iso, hhmm) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d, 0, toMinutes(hhmm));
}

// All trains in one direction on one service day, with real Date objects.
export function trainsOn(tt, iso, direction) {
  const key = tt.days[iso];
  if (!key) return [];
  return tt.schedules[key][direction].map((t) => ({
    ...t,
    serviceDate: iso,
    departAt: at(iso, t.depart),
    arriveAt: at(iso, t.arrive),
  }));
}

// Trains in a direction from `from` onward (looks back one day for after-midnight trains).
export function trainsFrom(tt, from, direction, horizonDays = 14) {
  const out = [];
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate() - 1);
  for (let i = 0; i <= horizonDays; i++) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    out.push(...trainsOn(tt, isoDate(day), direction));
  }
  return out.sort((a, b) => a.departAt - b.departAt);
}

export function isWorkDay(iso, settings) {
  return settings.workDays.includes(dateFromIso(iso).getDay());
}

// Earliest the train might leave: scheduled time minus the safety buffer.
export function platformBy(train, settings) {
  return addMinutes(train.departAt, -num(settings.bufferMinutes));
}
const num = (v) => Number(v) || 0;

// Time on a given service day for an "HH:MM" setting.
export function timeOn(iso, hhmm) { return at(iso, hhmm); }

// ---------- To work ----------
export function morningTrip(train, settings) {
  const legs = legMinutes(num(settings.officeMinutes));
  const platform = platformBy(train, settings);
  const leaveHome = addMinutes(platform, -num(settings.homeToTrain));
  const t0 = train.arriveAt;
  const atSubway = addMinutes(t0, legs.walkToSubway);
  const atStGeorge = addMinutes(atSubway, legs.line1);
  const onLine2 = addMinutes(atStGeorge, legs.transfer);
  const atBloorYonge = addMinutes(onLine2, legs.line2);
  const atWork = addMinutes(atBloorYonge, legs.walkToWork);
  const deadline = at(train.serviceDate, settings.arriveBy);
  return {
    train,
    leave: leaveHome,
    platform,
    arrive: atWork,
    atWork,
    onTime: atWork <= deadline,
    minutesSpare: Math.round((deadline - atWork) / 60000),
    steps: [
      { kind: "car", time: leaveHome, title: "Leave home", detail: "Drive to Rutherford GO and park" },
      { kind: "platform", time: platform, title: "On the Rutherford platform", detail: `${num(settings.bufferMinutes)} min before the train, in case it leaves early` },
      { kind: "go", time: train.departAt, title: "GO train leaves Rutherford", detail: "Barrie line, southbound (scheduled)" },
      { kind: "station", time: train.arriveAt, title: "Arrive Downsview Park", detail: "Down to the subway" },
      { kind: "line1", time: atSubway, title: "Line 1 south to St George", detail: "Toward Union, 11 stops" },
      { kind: "line2", time: onLine2, title: "Line 2 east at St George", detail: "1 stop to Bloor–Yonge" },
      { kind: "walk", time: atBloorYonge, title: "Arrive Bloor–Yonge", detail: "Walk to 2 Bloor St W" },
      { kind: "work", time: atWork, title: "At work", detail: "" },
    ],
  };
}

// "Leave at": trains on service day `iso` you can catch leaving home at `from` or later.
export function morningLeaveAt(tt, iso, from, settings, count = 5) {
  return trainsOn(tt, iso, "southbound")
    .map((t) => morningTrip(t, settings))
    .filter((p) => !from || p.leave >= from)
    .slice(0, count);
}

// "Arrive by": trains on day `iso` that get you to work by `target` and that you can still
// leave for (after `now`), latest (best) first.
export function morningArriveBy(tt, iso, now, target, settings, count = 5) {
  const deadline = at(iso, target);
  return trainsOn(tt, iso, "southbound")
    .map((t) => morningTrip(t, settings))
    .filter((p) => p.atWork <= deadline && p.leave >= now)
    .reverse()
    .slice(0, count);
}

// ---------- Home ----------
export function eveningMinutes(settings) {
  return num(settings.eveToStGeorge) + num(settings.eveLine1) + num(settings.eveBoard);
}

// The trip home on one train. `leaveAt` is when you walk out of the office; by default the
// latest time that still gets you on the platform before the earliest departure.
export function eveningTrip(train, settings, leaveAt = null) {
  const platform = platformBy(train, settings);
  const latestLeave = addMinutes(platform, -eveningMinutes(settings));
  const leave = leaveAt || latestLeave;
  const onLine1 = addMinutes(leave, num(settings.eveToStGeorge));
  const atDownsview = addMinutes(onLine1, num(settings.eveLine1));
  const onPlatform = addMinutes(atDownsview, num(settings.eveBoard));
  const spare = Math.round((platform - onPlatform) / 60000);
  return {
    train,
    latestLeave,
    leave,
    platform,
    arrive: train.arriveAt,
    home: train.arriveAt,
    spare,
    steps: [
      { kind: "work", time: leave, title: "Leave work", detail: "Walk to Bloor–Yonge, Line 2 west 1 stop" },
      { kind: "line1", time: onLine1, title: "Line 1 north at St George", detail: "Toward Vaughan, 11 stops" },
      { kind: "station", time: atDownsview, title: "Arrive Downsview Park", detail: "Up the stairs to the GO platform" },
      { kind: "platform", time: onPlatform, title: "On the GO platform",
        detail: spare > 0 ? `${spare} min to spare before ${fmtTime(platform).text}` : `Just in time: be there by ${fmtTime(platform).text}` },
      { kind: "go", time: train.departAt, title: "GO train leaves Downsview Park", detail: "Barrie line, northbound (scheduled)" },
      { kind: "car", time: train.arriveAt, title: "Arrive Rutherford", detail: "Back at your car" },
    ],
  };
}

// "Leave at": trains on service day `iso` you can still catch leaving the office at `from`.
// `from` = null means the whole day. The first is timed from `from` (with any wait shown); later ones from their latest leave time.
export function eveningLeaveAt(tt, iso, from, settings, count = 5) {
  const plans = trainsOn(tt, iso, "northbound")
    .map((t) => eveningTrip(t, settings))
    .filter((p) => !from || p.latestLeave >= from)
    .slice(0, count);
  if (plans.length && from) plans[0] = eveningTrip(plans[0].train, settings, from);
  return plans;
}

// "Arrive by": trains on day `iso` that reach Rutherford by `target`, latest (best) first.
export function eveningArriveBy(tt, iso, now, target, settings, count = 5) {
  const deadline = at(iso, target);
  return trainsOn(tt, iso, "northbound")
    .map((t) => eveningTrip(t, settings))
    .filter((p) => p.home <= deadline && p.latestLeave >= now)
    .reverse()
    .slice(0, count);
}

// Next / previous date in the timetable that has trains.
export function shiftDay(tt, iso, step) {
  const d = dateFromIso(iso);
  for (let i = 1; i <= 31; i++) {
    const next = isoDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() + step * i));
    if (tt.days[next]) return next;
    if (next < tt.firstDate || next > tt.lastDate) return null;
  }
  return null;
}

// ---------- Formatting ----------
export function fmtTime(d) {
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, "0");
  const ap = h < 12 ? "am" : "pm";
  h = h % 12 || 12;
  return { hm: `${h}:${m}`, ap, text: `${h}:${m} ${ap}` };
}

export function fmtCountdown(target, now) {
  const mins = Math.round((target - now) / 60000);
  if (mins <= 0) return "now";
  if (mins < 60) return `in ${mins} min`;
  const h = Math.floor(mins / 60), m = mins % 60;
  if (h < 24) return m ? `in ${h} h ${m} min` : `in ${h} h`;
  return null;
}

export function dayLabel(iso, now) {
  const today = isoDate(now);
  const tomorrow = isoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  if (iso === today) return "Today";
  if (iso === tomorrow) return "Tomorrow";
  return dateFromIso(iso).toLocaleDateString("en-CA", { weekday: "long", month: "short", day: "numeric" });
}
