import {
  DEFAULTS, morningLeaveAt, morningArriveBy, eveningLeaveAt, eveningArriveBy, eveningMinutes,
  slackMinutes, comfort, departuresFrom, trainUnderway, unusualWeekday,
  addMinutes, fmtTime, fmtCountdown, dayLabel, isoDate, isWorkDay, shiftDay, timeOn,
} from "./logic.js";
import { liveEnabled, fetchLive } from "./live.js";

const SETTINGS_KEY = "commute.settings.v1";
const TARGETS_KEY = "commute.targets.v1";
const CACHE_KEY = "commute.timetable.v1";
const ROWS = 5;                       // the next train, plus 4 more below it
const LIVE_EVERY_MS = 30000;          // ask for live times at most this often
const LIVE_MAX_AGE_MS = 5 * 60000;    // older live data is ignored, not shown as current
const FRESH_START_MS = 10 * 60000;    // away longer than this: start again at "next train, now"
const TIMETABLE_EVERY_MS = 60 * 60000;
const OFFSETS = [0, 15, 30, 60];      // one-tap "leaving in" choices, minutes

const DIR = { work: "southbound", home: "northbound" };
const STOP = { work: "RU", home: "DW" };
const FROM = { work: "Rutherford", home: "Downsview Park" };
const TO = { work: "Downsview Park", home: "Rutherford" };
const START = { work: "home", home: "work" }; // where the trip starts

const state = {
  tt: null,
  view: "work",
  settings: load(SETTINGS_KEY, DEFAULTS),
  targets: load(TARGETS_KEY, { work: null, home: null }), // saved "Arrive by" times
  live: {}, // stop code -> { data, error, triedAt, loading }
  ...freshPlan(),
};

// What the app shows when you open it: today, leaving now, everything folded.
function freshPlan() {
  return {
    day: null,                               // selected date; null = today
    mode: { work: "leave", home: "leave" },  // "leave" or "arrive"
    offset: { work: 0, home: 0 },            // leaving in this many minutes
    leaveTime: { work: null, home: null },   // or at this "HH:MM" (wins over offset)
    open: new Set(),                         // trains whose steps are open
    timeOpen: false,                         // "Set time" panel
    calOpen: false,
    calMonth: null,                          // "YYYY-MM" shown in the calendar
    showAll: false,                          // whole day instead of the next few
  };
}

function load(key, defaults) {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(key) || "{}") }; }
  catch { return { ...defaults }; }
}
const save = () => {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  localStorage.setItem(TARGETS_KEY, JSON.stringify(state.targets));
};

// Allow tests/screenshots to pin the clock: ?now=2026-12-14T07:20
function now() {
  const p = new URLSearchParams(location.search).get("now");
  return p ? new Date(p) : new Date();
}

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const T = (d) => fmtTime(d).text;
const big = (d) => { const f = fmtTime(d); return `${f.hm}<small>${f.ap}</small>`; };
const hhmm = (d) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const textOf = (v) => { const [h, m] = v.split(":").map(Number); return T(new Date(2000, 0, 1, h, m)); };
const keyOf = (p) => `${p.train.serviceDate}|${p.train.trip}`;
const dateOf = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d); };
const duration = (mins) => (mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ""}`);
const isTime = (v) => /^\d{2}:\d{2}$/.test(v);

const selDay = (n) => state.day || isoDate(n);
const isToday = (n) => selDay(n) === isoDate(n);
const targetOf = (tab) => state.targets[tab] || (tab === "work" ? state.settings.arriveBy : state.settings.homeArriveBy);

// ---------------- Timetable ----------------
let timetableAt = 0; // when we last got it from the network
const savedTimetable = () => { try { return JSON.parse(localStorage.getItem(CACHE_KEY)); } catch { return null; } };

async function refreshTimetable() {
  try {
    const res = await fetch("timetable.json", { cache: "no-cache" });
    if (!res.ok) return;
    state.tt = await res.json();
    timetableAt = Date.now();
    localStorage.setItem(CACHE_KEY, JSON.stringify(state.tt));
  } catch { /* offline: keep the saved copy */ }
}

// ---------------- Live times ----------------
function refreshLive(stop) {
  if (!liveEnabled(state.settings) || !navigator.onLine) return;
  const cur = state.live[stop] || {};
  if (cur.loading || (cur.triedAt && Date.now() - cur.triedAt < LIVE_EVERY_MS)) return;
  const entry = state.live[stop] = { ...cur, loading: true };
  const done = (result) => {
    if (state.live[stop] !== entry) return; // settings changed meanwhile
    state.live[stop] = { ...entry, loading: false, triedAt: Date.now(), ...result };
    render();
  };
  fetchLive(state.settings, stop).then(
    (data) => done({ data, error: null }),
    (e) => done({ error: String(e.message || e) }),
  );
}

// Live data for a tab, only while it's recent enough to trust.
function liveData(tab) {
  const d = liveEnabled(state.settings) && state.live[STOP[tab]]?.data;
  return d && Date.now() - new Date(d.fetchedAt) < LIVE_MAX_AGE_MS ? d : null;
}

// ---------------- Planning ----------------
// When you'd set off: now + offset, or the chosen time on the selected day. null = whole day.
function leaveFrom(tab, n) {
  if (state.leaveTime[tab]) return timeOn(selDay(n), state.leaveTime[tab]);
  return isToday(n) ? addMinutes(n, state.offset[tab]) : null;
}

function plansFor(tab, n, live) {
  const { tt, settings } = state;
  const iso = selDay(n);
  const count = state.showAll ? 99 : ROWS;
  if (state.mode[tab] === "arrive")
    return (tab === "work" ? morningArriveBy : eveningArriveBy)(tt, iso, n, targetOf(tab), settings, count, live);
  return (tab === "work" ? morningLeaveAt : eveningLeaveAt)(tt, iso, leaveFrom(tab, n), settings, count, live);
}

function headingFor(tab, n) {
  if (state.mode[tab] === "arrive") return `Latest train for ${textOf(targetOf(tab))}`;
  if (state.leaveTime[tab] || state.offset[tab]) return `If you leave at ${T(leaveFrom(tab, n))}`;
  return isToday(n) ? "If you leave now" : "First train of the day";
}

function emptyText(tab, n) {
  const today = isToday(n);
  if (state.mode[tab] === "arrive") {
    const goal = `${tab === "work" ? "gets you to work" : "reaches Rutherford"} by ${textOf(targetOf(tab))}`;
    return today ? `No train left today ${goal}.` : `No train ${goal} on this day.`;
  }
  if (today || state.leaveTime[tab]) return `No more trains to ${TO[tab]} you can catch ${today ? "today" : "that day"}.`;
  return `No trains to ${TO[tab]} on this day.`;
}

// ---------------- Pieces ----------------
// Row of days (next 5 with trains) plus a calendar button for any date.
function dateStrip(n) {
  const sel = selDay(n), tdy = isoDate(n);
  const days = [];
  let iso = state.tt.days[tdy] ? tdy : shiftDay(state.tt, tdy, 1);
  while (iso && days.length < 5) { days.push(iso); iso = shiftDay(state.tt, iso, 1); }
  const inStrip = days.includes(sel) || sel === tdy;
  const chip = (d) => {
    const dt = dateOf(d);
    const name = d === tdy ? "Today" : dt.toLocaleDateString("en-CA", { weekday: "short" }).replace(".", "");
    return `<button class="day${d === sel ? " on" : ""}" data-day="${d}" aria-pressed="${d === sel}"><span>${name}</span><b>${dt.getDate()}</b></button>`;
  };
  return `
    <div class="days" role="group" aria-label="Day">
      ${days.map(chip).join("")}
      <button class="day cal${inStrip ? "" : " on"}" data-cal aria-expanded="${state.calOpen}" aria-label="Open calendar">
        ${inStrip ? `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>`
          : `<span>${MONTHS[dateOf(sel).getMonth()].slice(0, 3)}</span><b>${dateOf(sel).getDate()}</b>`}
      </button>
    </div>
    ${state.calOpen ? calendarHTML(n) : ""}`;
}

// Month grid. Days with trains can be tapped; arrows switch months.
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function calendarHTML(n) {
  const sel = selDay(n), tdy = isoDate(n);
  const ym = state.calMonth || sel.slice(0, 7);
  const [y, m] = ym.split("-").map(Number);
  const cells = Array(new Date(y, m - 1, 1).getDay()).fill("<span></span>");
  for (let d = 1; d <= new Date(y, m, 0).getDate(); d++) {
    const iso = `${ym}-${String(d).padStart(2, "0")}`;
    const cls = `cd${iso === tdy ? " today" : ""}${iso === sel ? " sel" : ""}`;
    cells.push(state.tt.days[iso] && iso >= tdy
      ? `<button class="${cls} has" data-day="${iso}">${d}</button>` : `<span class="${cls}">${d}</span>`);
  }
  const last = state.tt.lastDate;
  return `
    <div class="calendar">
      <div class="cal-head">
        <button data-month="-1" ${ym <= tdy.slice(0, 7) ? "disabled" : ""} aria-label="Previous month">‹</button>
        <b>${MONTHS[m - 1]} ${y}</b>
        <button data-month="1" ${ym >= last.slice(0, 7) ? "disabled" : ""} aria-label="Next month">›</button>
      </div>
      <div class="cal-grid">${["S", "M", "T", "W", "T", "F", "S"].map((w) => `<span class="cw">${w}</span>`).join("")}${cells.join("")}</div>
      <p class="note">GO has published times up to ${MONTHS[dateOf(last).getMonth()]} ${dateOf(last).getDate()}. More dates appear on their own.</p>
    </div>`;
}

// "When are you leaving?": one-tap choices, plus a panel for an exact time or an arrive-by time.
function leaveBar(tab, n) {
  const arrive = state.mode[tab] === "arrive";
  const custom = arrive || state.leaveTime[tab];
  const label = arrive ? textOf(targetOf(tab)) : state.leaveTime[tab] ? textOf(state.leaveTime[tab]) : "Set time";
  const chips = isToday(n)
    ? OFFSETS.map((o) => [o, o ? (o < 60 ? `${o} min` : "1 hour") : "Now"])
    : [[0, "All day"]];
  return `
    <div class="leave">
      <p class="label">${isToday(n) ? `Leaving ${START[tab]} in…` : `Leaving ${START[tab]}`}</p>
      <div class="chips" role="group" aria-label="When are you leaving">
        ${chips.map(([o, text]) => { const on = !custom && state.offset[tab] === o; return `<button class="chip${on ? " on" : ""}" data-offset="${o}" aria-pressed="${on}">${text}</button>`; }).join("")}
        <button class="chip set${custom ? " on" : ""}" data-settime aria-expanded="${state.timeOpen}">${label}</button>
      </div>
      ${state.timeOpen ? timePanel(tab, n, arrive) : ""}
    </div>`;
}

function timePanel(tab, n, arrive) {
  const from = leaveFrom(tab, n);
  const value = arrive ? targetOf(tab) : from ? hhmm(from) : "";
  const label = arrive ? (tab === "work" ? "At work by" : "At Rutherford by") : `Leaving ${START[tab]} at`;
  return `
    <div class="panel">
      <div class="seg" role="group">
        <button data-mode="leave" aria-pressed="${!arrive}">Leave at</button>
        <button data-mode="arrive" aria-pressed="${arrive}">Arrive by</button>
      </div>
      <div class="when"><label for="time">${label}</label><input id="time" type="time" value="${esc(value)}"></div>
    </div>`;
}

function dayNote(tab, n) {
  const iso = selDay(n);
  if (isoDate(n) > state.tt.lastDate)
    return `<p class="banner">The saved timetable ended on ${esc(state.tt.lastDate)}. Open the app with a connection to update it.</p>`;
  const u = unusualWeekday(state.tt, iso, DIR[tab]);
  if (!u) return "";
  const day = isToday(n) ? "today" : "this day";
  return `<p class="banner">${u.trains <= u.usual * 0.6
    ? `Reduced service: ${u.trains} ${u.trains === 1 ? "train" : "trains"} ${day}, usually ${u.usual}.`
    : `Special timetable ${day}, some times differ.`}</p>`;
}

function trainPill(t) {
  if (t.cancelled) return `<span class="pill bad">Cancelled</span>`;
  if (!t.live) return "";
  if (t.delayMin >= 1) return `<span class="pill bad">${t.delayMin} min late</span>`;
  if (t.delayMin <= -1) return `<span class="pill bad">${-t.delayMin} min early</span>`;
  return `<span class="pill good">On time</span>`;
}
const wasTime = (t) => (t.delayMin ? `<s>${T(t.departAt)}</s>` : "");
const platformOf = (t) => (t.live && t.live.platform && !t.cancelled ? `Platform ${esc(t.live.platform)}` : "");
const rideMin = (t) => Math.round((t.arriveAt - t.departAt) / 60000);

// "On time" / "16 min late" for work, on weekday mornings.
function workBadge(p) {
  if (!isWorkDay(p.train.serviceDate, state.settings) || p.train.departAt.getHours() >= 12) return "";
  return p.onTime ? `<span class="pill good">On time</span>` : `<span class="pill bad">${-p.minutesSpare} min late</span>`;
}

function stepsHTML(p) {
  return `<ol class="steps">${p.steps.map((s) => `
    <li class="step ${s.kind}">
      <span class="t">${big(s.time)}</span><span class="rail"><i></i></span>
      <span class="what"><b>${esc(s.title)}</b>${s.detail ? `<span>${esc(s.detail)}</span>` : ""}</span>
    </li>`).join("")}</ol>`;
}

// The answer to "is that train comfortable?": how many minutes you have to spare.
const MOOD = { tight: "Tight", fine: "Good", calm: "Calm" };
function verdict(tab, p, n) {
  const verb = `Leave by <b>${T(p.latestLeave)}</b>`;
  const from = state.mode[tab] === "arrive" ? (isToday(n) ? n : null) : leaveFrom(tab, n);
  if (!from) return `<div class="verdict"><p>${verb}</p></div>`;
  const slack = slackMinutes(p, from);
  const mood = comfort(slack);
  const spare = slack < 1 ? "no time to spare" : `${duration(slack)} to spare`;
  return `<div class="verdict ${mood}"><p class="mood"><i></i>${MOOD[mood]}, ${spare}</p><p>${verb}</p></div>`;
}

function heroHTML(tab, p, n) {
  const t = p.train;
  const inTxt = isToday(n) ? fmtCountdown(t.leavesAt, n) : null;
  const open = state.open.has("hero");
  const plat = platformOf(t);
  return `
    <section class="hero" aria-label="Your train">
      <div class="hero-top"><h2>${esc(headingFor(tab, n))}</h2><p>${wasTime(t)}${trainPill(t)}</p></div>
      <div class="dep">
        <p class="dep-time">${big(t.leavesAt)}</p>
        <p class="dep-in">${inTxt === "now" ? "leaving now" : inTxt || ""}</p>
      </div>
      <div class="ride">
        <span>${FROM[tab]}</span>
        <i class="track" aria-hidden="true"></i>
        <span>${TO[tab]} <b>${T(t.reachesAt)}</b></span>
      </div>
      ${verdict(tab, p, n)}
      <div class="hero-foot">
        <p>${tab === "work" ? `At work <b>${T(p.arrive)}</b> ${workBadge(p)}` : plat || `${rideMin(t)} min ride`}</p>
        <button class="more" data-toggle="hero" aria-expanded="${open}">${open ? "Hide steps" : "All steps"}</button>
      </div>
      ${open ? `<div class="hero-steps">${stepsHTML(p)}</div>` : ""}
    </section>`;
}

// For when you're already at the station: trains you couldn't reach from home/work any more,
// and the one that is between the two stations right now.
function stationHTML(tab, n, live, hero) {
  if (!isToday(n) || state.mode[tab] === "arrive" || state.offset[tab] || state.leaveTime[tab]) return "";
  const iso = selDay(n), dir = DIR[tab];
  const riding = trainUnderway(state.tt, iso, dir, n, live);
  const sooner = departuresFrom(state.tt, iso, dir, n, live)
    .filter((t) => !t.cancelled && (!hero || t.leavesAt < hero.train.leavesAt))
    .slice(0, 3);
  let html = "";
  if (riding) {
    const done = Math.round(100 * (n - riding.leavesAt) / (riding.reachesAt - riding.leavesAt));
    html += `<div class="riding"><p><b>${T(riding.departAt)} train</b> is on its way, arrives ${fmtCountdown(riding.reachesAt, n)}</p>
      <div class="ride-bar" aria-hidden="true"><i style="left:${done}%"></i></div></div>`;
  }
  if (sooner.length)
    html += `<div class="sooner"><p>Already at ${FROM[tab]}?</p>
      ${sooner.map((t) => `<p><b>${T(t.leavesAt)}</b> ${fmtCountdown(t.leavesAt, n)}${t.delayMin ? trainPill(t) : ""}</p>`).join("")}</div>`;
  return html;
}

function rowHTML(tab, p, n) {
  const t = p.train;
  const k = keyOf(p);
  const open = state.open.has(k);
  const inTxt = isToday(n) && !t.cancelled ? fmtCountdown(t.leavesAt, n) : null;
  const plat = platformOf(t);
  const late = tab === "work" && workBadge(p) && !p.onTime;
  return `
    <div class="row${t.cancelled ? " gone" : ""}">
      <button data-toggle="${esc(k)}" aria-expanded="${open}">
        <span class="rdep">${big(t.leavesAt)}${wasTime(t)}</span>
        <span class="rmid"><b>Leave by ${T(p.latestLeave)}</b><span${late ? ` class="late"` : ""}>${tab === "work" ? `At work ${T(p.arrive)}` : `Rutherford ${T(t.reachesAt)}`}${plat ? ` · ${plat}` : ""}</span></span>
        <span class="rend">${trainPill(t)}${inTxt ? `<span>${inTxt}</span>` : ""}</span>
      </button>
      ${open ? stepsHTML(p) : ""}
    </div>`;
}

// How fresh the times are.
function freshness(tab, n) {
  const gen = new Date(state.tt.generatedAt);
  const schedule = `GO's timetable, last changed ${gen.toLocaleDateString("en-CA", { month: "short", day: "numeric" })}.`;
  if (!liveEnabled(state.settings))
    return `<p class="note">Scheduled times. ${schedule} <button class="link" data-golive>Turn on live delays</button></p>`;
  const L = state.live[STOP[tab]] || {};
  const live = !isToday(n) ? "Live delays only show for today."
    : liveData(tab) ? `Live from Metrolinx at ${T(new Date(L.data.fetchedAt))}. Trains without a tag have no live report yet.`
      : L.error ? `${/access code/.test(L.error) ? "The live access code in Settings is wrong" : "Live delays aren't available right now"}, so these are scheduled times.` : "Getting live delays…";
  return `<p class="note">${live} ${schedule}</p>`;
}

function statusHTML(tab, n) {
  if (liveEnabled(state.settings) && isToday(n)) {
    if (liveData(tab)) return `<i class="on"></i>Live ${T(new Date(state.live[STOP[tab]].data.fetchedAt))}`;
    if (!state.live[STOP[tab]]?.error && navigator.onLine) return `<i></i>Loading live`;
    return `<i></i>Live unavailable`;
  }
  return `<i></i>Scheduled`;
}

// ---------------- A direction tab ----------------
function renderTab(tab, n) {
  const view = $(`#view-${tab}`);
  if (isToday(n)) refreshLive(STOP[tab]);
  const live = liveData(tab);
  const plans = plansFor(tab, n, live);
  const hero = plans.find((p) => !p.train.cancelled);
  const rest = plans.filter((p) => p !== hero);
  const next = shiftDay(state.tt, selDay(n), 1);
  const listTitle = state.mode[tab] === "arrive" ? "Earlier trains" : "Later trains";

  $("#status").innerHTML = statusHTML(tab, n);
  view.innerHTML = `
    ${dateStrip(n)}
    ${leaveBar(tab, n)}
    ${dayNote(tab, n)}
    ${hero ? heroHTML(tab, hero, n) : `<section class="empty"><p>${esc(emptyText(tab, n))}</p>
      ${next ? `<button class="btn" data-day="${next}">See ${esc(dayLabel(next, n).split(",")[0])}</button>` : ""}</section>`}
    ${stationHTML(tab, n, live, hero)}
    ${rest.length ? `<h2 class="label">${listTitle} to ${TO[tab]}</h2><div class="list">${rest.map((p) => rowHTML(tab, p, n)).join("")}</div>` : ""}
    ${!state.showAll && plans.length === ROWS ? `<button class="btn quiet" data-all>Show the whole day</button>` : ""}
    ${freshness(tab, n)}`;
  wireTab(view, tab, n);
}

function wireTab(view, tab, n) {
  const on = (sel, fn) => view.querySelectorAll(sel).forEach((el) => el.addEventListener("click", () => {
    document.activeElement?.blur?.(); // iPhones leave the time box focused, which would block the redraw
    fn(el.dataset);
    render();
  }));
  on("[data-day]", ({ day }) => {
    const { mode } = state;
    Object.assign(state, freshPlan(), { mode }); // another day keeps "Arrive by", drops the rest
    state.day = day === isoDate(n) ? null : day;
  });
  on("[data-cal]", () => { state.calOpen = !state.calOpen; state.calMonth = null; });
  on("[data-month]", ({ month }) => {
    const [y, m] = (state.calMonth || selDay(n).slice(0, 7)).split("-").map(Number);
    state.calMonth = isoDate(new Date(y, m - 1 + Number(month), 1)).slice(0, 7);
  });
  on("[data-offset]", ({ offset }) => {
    state.offset[tab] = Number(offset);
    state.leaveTime[tab] = null;
    state.mode[tab] = "leave";
    state.timeOpen = false;
  });
  on("[data-settime]", () => { state.timeOpen = !state.timeOpen; });
  on("[data-mode]", ({ mode }) => { state.mode[tab] = mode; });
  on("[data-toggle]", ({ toggle }) => { state.open.has(toggle) ? state.open.delete(toggle) : state.open.add(toggle); });
  on("[data-all]", () => { state.showAll = true; });
  view.querySelector("[data-golive]")?.addEventListener("click", openLiveSettings);

  const input = view.querySelector("#time");
  input?.addEventListener("change", () => {
    if (!isTime(input.value)) return;
    if (state.mode[tab] === "leave") state.leaveTime[tab] = input.value;
    else { state.targets[tab] = input.value; save(); }
    // The iPhone wheel fires "change" while it's still spinning, so redraw once it closes.
  });
  input?.addEventListener("blur", () => setTimeout(render));
}

// ---------------- Settings ----------------
const FIELDS = [
  ["General", [
    ["arriveBy", "time", "Be at work by", "Decides which morning trains count as on time"],
    ["homeArriveBy", "time", "Back at Rutherford by", "Starting point for Arrive by in the evening"],
    ["bufferMinutes", "number", "Safety buffer", "Minutes early on the platform, in case the train leaves early"],
  ]],
  ["Morning", [
    ["homeToTrain", "number", "Home to Rutherford platform", "Drive, park and walk to the platform"],
    ["officeMinutes", "number", "Downsview Park to office", "Line 1, St George transfer, Line 2 and the walk"],
  ]],
  ["Evening", [
    ["eveToStGeorge", "number", "Office to Line 1 at St George", "Walk out, Line 2 west and transfer"],
    ["eveLine1", "number", "Line 1 to Downsview Park", "Time on the subway"],
    ["eveBoard", "number", "Stairs to the GO platform", "At Downsview Park"],
  ]],
];

function renderSettings() {
  const { tt, settings } = state;
  const view = $("#view-settings");
  if (view.dataset.ready) return; // don't wipe inputs while typing
  view.dataset.ready = "1";
  const field = ([k, type, label, help]) => `
    <div class="field"><label for="s-${k}">${label}<small>${help}</small></label>
      ${type === "time" ? `<input id="s-${k}" data-key="${k}" type="time" value="${esc(settings[k])}">`
        : `<span class="num"><input id="s-${k}" data-key="${k}" type="number" min="0" max="180" inputmode="numeric" value="${esc(settings[k])}"> min</span>`}
    </div>`;
  view.innerHTML = `
    ${FIELDS.map(([group, fields]) => `<h2 class="label">${group}</h2><div class="card">${fields.map(field).join("")}</div>`).join("")}
    <p class="note">Office door to GO platform in the evening: <b id="eve-total">${eveningMinutes(settings)}</b> min in total.</p>
    <h2 class="label" id="live-settings">Live delays</h2>
    <div class="card">
      <div class="field"><label for="s-liveOn">Show live delays<small>Needs your own relay address and access code</small></label>
        <input id="s-liveOn" data-key="liveOn" type="checkbox" ${settings.liveOn ? "checked" : ""}></div>
      <div class="field"><label for="s-liveUrl">Relay address</label>
        <input id="s-liveUrl" class="wide" data-key="liveUrl" type="url" autocapitalize="off" placeholder="https://…workers.dev" value="${esc(settings.liveUrl)}"></div>
      <div class="field"><label for="s-liveCode">Access code</label>
        <input id="s-liveCode" class="wide" data-key="liveCode" type="password" value="${esc(settings.liveCode)}"></div>
      <div class="field"><span id="live-result" role="status">Check that it works</span><button class="btn small" id="live-test">Test</button></div>
    </div>
    <button class="btn quiet" id="reset">Reset times to defaults</button>
    <p class="note">GO's timetable covers ${esc(tt.firstDate)} to ${esc(tt.lastDate)} and is saved on this phone, so the app works underground. It's rebuilt from GO's data every day.</p>
    <p class="note">${esc(tt.attribution || "")} This app is not affiliated with or endorsed by Metrolinx or the TTC. Subway times are estimates.</p>`;
  view.querySelectorAll("input[data-key]").forEach((inp) => inp.addEventListener("change", () => {
    const k = inp.dataset.key;
    if (inp.type === "checkbox") state.settings[k] = inp.checked;
    else if (inp.type === "number") { const v = parseInt(inp.value, 10); if (v >= 0 && v <= 180) state.settings[k] = v; else inp.value = state.settings[k]; }
    else if (inp.type === "time") { if (isTime(inp.value)) state.settings[k] = inp.value; }
    else state.settings[k] = inp.value.trim();
    if (k === "arriveBy") state.targets.work = null; // a new default replaces the last "Arrive by" choice
    if (k === "homeArriveBy") state.targets.home = null;
    if (k.startsWith("live")) state.live = {};
    save();
    $("#eve-total").textContent = eveningMinutes(state.settings);
  }));
  $("#live-test").addEventListener("click", async () => {
    const out = $("#live-result");
    const { liveUrl, liveCode } = state.settings;
    if (!liveUrl || !liveCode) { out.textContent = "Fill in the address and access code first."; return; }
    out.textContent = "Checking…";
    try {
      const { trains } = await fetchLive(state.settings, "RU");
      out.textContent = `Working. ${trains.length} live ${trains.length === 1 ? "train" : "trains"} at Rutherford.${state.settings.liveOn ? "" : " Turn on the switch above to use it."}`;
    } catch (e) {
      out.textContent = /access code/.test(e.message) ? "The access code is wrong." : "Couldn't reach the relay. Check the address and your connection.";
    }
  });
  $("#reset").addEventListener("click", () => {
    const { liveOn, liveUrl, liveCode } = state.settings; // keep the live setup, it's a pain to retype
    state.settings = { ...DEFAULTS, liveOn, liveUrl, liveCode };
    state.targets = { work: null, home: null };
    save();
    delete view.dataset.ready;
    renderSettings();
  });
}

function openLiveSettings() {
  show("settings");
  $("#live-settings").scrollIntoView();
}

// ---------------- Shell ----------------
const KICKER = { work: "To work", home: "Going home", settings: "" };
const TITLE = {
  work: `Rutherford <i>→</i> Downsview`,
  home: `Downsview <i>→</i> Rutherford`,
  settings: "Settings",
};

function render() {
  const n = now();
  const { view } = state;
  if (state.day && state.day <= isoDate(n)) state.day = null; // a past day selected overnight -> today
  $("#kicker").textContent = KICKER[view];
  $("#title").innerHTML = TITLE[view];
  $("#swap").hidden = $("#status").hidden = view === "settings";
  for (const v of Object.keys(TITLE)) $(`#view-${v}`).hidden = v !== view;
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.view === view)));
  if (!state.tt) {
    $(`#view-${view}`).innerHTML = `<p class="banner">Couldn't load the timetable. Connect to the internet once and reopen the app.</p>`;
    return;
  }
  // Don't redraw while the time picker is being used.
  if (document.activeElement?.id === "time") return;
  if (view === "settings") renderSettings();
  else renderTab(view, n);
}

function show(view) {
  state.view = view;
  document.activeElement?.blur?.();
  state.timeOpen = state.calOpen = state.showAll = false;
  state.open.clear();
  if (view !== "settings") delete $("#view-settings").dataset.ready;
  render();
  window.scrollTo({ top: 0 });
}

const defaultView = () => {
  const p = new URLSearchParams(location.search).get("tab");
  return TITLE[p] ? p : now().getHours() >= 12 ? "home" : "work"; // afternoon: open on the way home
};

document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => show(b.dataset.view)));
$("#swap").addEventListener("click", () => show(state.view === "work" ? "home" : "work"));
$("#status").addEventListener("click", openLiveSettings);

// iPhones keep a home-screen app in memory for days, so coming back has to act like opening it.
let hiddenAt = 0;
let updateReady = false;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    hiddenAt = Date.now();
    if (updateReady) location.reload();
    return;
  }
  if (hiddenAt && Date.now() - hiddenAt > FRESH_START_MS) {
    Object.assign(state, freshPlan());
    show(defaultView());
  } else render();
  if (Date.now() - timetableAt > TIMETABLE_EVERY_MS) refreshTimetable().then(render);
  navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {});
});
setInterval(() => { if (!document.hidden) render(); }, 10000);

// When a new version of the app has downloaded, switch to it: right away if you've only just
// opened the app, otherwise the next time you leave it.
if ("serviceWorker" in navigator) {
  const hadVersion = Boolean(navigator.serviceWorker.controller);
  const openedAt = Date.now();
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadVersion) return; // first visit: this page is already the newest
    if (Date.now() - openedAt < 8000 && state.view !== "settings") location.reload();
    else updateReady = true;
  });
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

(async () => {
  state.view = defaultView();
  state.tt = savedTimetable(); // show the saved timetable at once, then check for a newer one
  if (state.tt) render();
  await refreshTimetable();
  render();
})();
