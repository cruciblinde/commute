// Pure trip-planning logic (no DOM), shared by the app and the tests.
// All times are handled in the phone's local time zone, which for this app is Toronto.

export const DEFAULTS = {
  arriveBy: "08:50",      // be at work by
  officeMinutes: 32,      // Downsview Park <-> office door (TTC + transfer + walking), each way
  workDays: [1, 2, 3, 4, 5], // Mon..Fri (0 = Sunday)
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

// ---------- To work ----------
export function morningTrip(train, settings) {
  const legs = legMinutes(settings.officeMinutes);
  const t0 = train.arriveAt;
  const atSubway = addMinutes(t0, legs.walkToSubway);
  const atStGeorge = addMinutes(atSubway, legs.line1);
  const onLine2 = addMinutes(atStGeorge, legs.transfer);
  const atBloorYonge = addMinutes(onLine2, legs.line2);
  const atWork = addMinutes(atBloorYonge, legs.walkToWork);
  const deadline = at(train.serviceDate, settings.arriveBy);
  return {
    train,
    atWork,
    onTime: atWork <= deadline,
    minutesSpare: Math.round((deadline - atWork) / 60000),
    steps: [
      { kind: "go", time: train.departAt, title: "GO train from Rutherford", detail: "Barrie line, southbound" },
      { kind: "station", time: train.arriveAt, title: "Arrive Downsview Park", detail: "Walk to the subway" },
      { kind: "line1", time: atSubway, title: "Line 1 south to St George", detail: "Toward Union, 11 stops" },
      { kind: "line2", time: onLine2, title: "Line 2 east at St George", detail: "1 stop to Bloor–Yonge" },
      { kind: "walk", time: atBloorYonge, title: "Arrive Bloor–Yonge", detail: "Walk to 2 Bloor St W" },
      { kind: "work", time: atWork, title: "At work", detail: "" },
    ],
  };
}

// The work day whose morning we should plan for: today if its latest on-time train
// hasn't left yet, otherwise the next work day with service.
export function commuteDay(tt, now, settings, horizonDays = 14) {
  for (let i = 0; i <= horizonDays; i++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const iso = isoDate(day);
    if (!isWorkDay(iso, settings) || !tt.days[iso]) continue;
    const trips = trainsOn(tt, iso, "southbound").map((t) => morningTrip(t, settings));
    const latest = latestOnTime(trips);
    if (latest && latest.train.departAt >= now) return { iso, trips, latest };
  }
  return null;
}

export function latestOnTime(trips) {
  const ok = trips.filter((t) => t.onTime);
  return ok.length ? ok[ok.length - 1] : null;
}

// Morning list: trains from 4:00 until two trains after the latest on-time one.
export function morningList(day) {
  const idx = day.trips.indexOf(day.latest);
  return day.trips.filter((t, i) => i <= idx + 2 && t.train.departAt.getHours() >= 4 && toMinutes(t.train.depart) < 24 * 60);
}

// ---------- Home ----------
export function eveningTrip(train, settings) {
  const legs = legMinutes(settings.officeMinutes);
  const leaveWork = addMinutes(train.departAt, -settings.officeMinutes);
  const onLine2 = addMinutes(leaveWork, legs.walkToWork);
  const atStGeorge = addMinutes(onLine2, legs.line2);
  const onLine1 = addMinutes(atStGeorge, legs.transfer);
  const atDownsview = addMinutes(onLine1, legs.line1);
  return {
    train,
    leaveWork,
    home: train.arriveAt,
    steps: [
      { kind: "work", time: leaveWork, title: "Leave work", detail: "Walk to Bloor–Yonge" },
      { kind: "line2", time: onLine2, title: "Line 2 west to St George", detail: "1 stop" },
      { kind: "line1", time: onLine1, title: "Line 1 north at St George", detail: "Toward Vaughan, 11 stops to Downsview Park" },
      { kind: "station", time: atDownsview, title: "Arrive Downsview Park", detail: "Walk to the GO platform" },
      { kind: "go", time: train.departAt, title: "GO train to Rutherford", detail: "Barrie line, northbound" },
      { kind: "car", time: train.arriveAt, title: "Arrive Rutherford", detail: "Back at your car" },
    ],
  };
}

// Evening trips you can still make (leave-work time not yet passed), soonest first.
export function eveningOptions(tt, now, settings, count = 8) {
  return trainsFrom(tt, now, "northbound")
    .map((t) => eveningTrip(t, settings))
    .filter((e) => e.leaveWork >= now)
    .slice(0, count);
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
