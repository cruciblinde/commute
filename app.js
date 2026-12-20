import {
  DEFAULTS, morningLeaveAt, morningArriveBy, eveningLeaveAt, eveningArriveBy, eveningMinutes,
  fmtTime, fmtCountdown, dayLabel, isoDate, isWorkDay, shiftDay, timeOn,
} from "./logic.js";
import { liveEnabled, fetchLive, applyLive, liveText } from "./live.js";

const SETTINGS_KEY = "commute.settings.v1";
const UI_KEY = "commute.ui.v1";
const CACHE_KEY = "commute.timetable.v1";
const ROWS = 5; // the next train, plus 4 more collapsed below it

const state = {
  tt: null,
  view: "work",
  day: null, // selected date (YYYY-MM-DD); null = today
  settings: load(SETTINGS_KEY, DEFAULTS),
  ui: load(UI_KEY, { workMode: "leave", homeMode: "leave", workTarget: null, homeTarget: null }),
  leaveTime: { work: null, home: null }, // null = now (not saved, resets when the app reopens)
  open: { work: new Set(), home: new Set() }, // collapsed rows the user opened
  live: {}, // stop code -> { data, at, error, loading }
  controlsOpen: false, // leave-at / arrive-by panel
  calOpen: false,      // month calendar
  calMonth: null,      // "YYYY-MM" shown in the calendar
  stepsOpen: false,    // "Trip details" open
};

const LIVE_EVERY_MS = 30000;
// Fetch live times for a stop if live is switched on and the data is older than 30 s.
function refreshLive(stop) {
  if (!liveEnabled(state.settings) || !navigator.onLine) return;
  const cur = state.live[stop] || {};
  if (cur.loading || (cur.at && Date.now() - cur.at < LIVE_EVERY_MS)) return;
  state.live[stop] = { ...cur, loading: true };
  fetchLive(state.settings, stop)
    .then((data) => { state.live[stop] = { data, at: Date.now() }; })
    .catch((e) => { state.live[stop] = { ...cur, error: String(e.message || e), at: Date.now() }; })
    .finally(() => render());
}

function load(key, defaults) {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(key) || "{}") }; }
  catch { return { ...defaults }; }
}
const save = () => {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  localStorage.setItem(UI_KEY, JSON.stringify(state.ui));
};

// Allow tests/screenshots to pin the clock: ?now=2026-12-14T07:20
function now() {
  const p = new URLSearchParams(location.search).get("now");
  return p ? new Date(p) : new Date();
}

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const timeHTML = (d) => { const f = fmtTime(d); return `${f.hm}<small>${f.ap}</small>`; };
const hhmm = (d) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const textOf = (v) => { const [h, m] = v.split(":").map(Number); return fmtTime(new Date(2000, 0, 1, h, m)).text; };
const keyOf = (p) => `${p.train.serviceDate}|${p.train.trip}`;

async function loadTimetable() {
  try {
    const res = await fetch("timetable.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(res.status);
    const tt = await res.json();
    localStorage.setItem(CACHE_KEY, JSON.stringify(tt));
    return tt;
  } catch {
    const cached = localStorage.getItem(CACHE_KEY);
    return cached ? JSON.parse(cached) : null;
  }
}

function staleWarning(tt, n) {
  return isoDate(n) > tt.lastDate
    ? `<div class="warn">The saved timetable ends on ${esc(tt.lastDate)}. Open the app with a connection to update it.</div>` : "";
}

function stepsHTML(steps) {
  return `<ol class="steps">${steps.map((s) => `
    <li class="step ${s.kind}">
      <div class="t">${fmtTime(s.time).hm}<small>${fmtTime(s.time).ap}</small></div>
      <div class="rail"><span class="dot"></span></div>
      <div class="what"><b>${esc(s.title)}</b>${s.detail ? `<span>${esc(s.detail)}</span>` : ""}</div>
    </li>`).join("")}</ol>`;
}

function badge(p, short = false) {
  if (!isWorkDay(p.train.serviceDate, state.settings) || p.train.departAt.getHours() >= 12) return "";
  if (p.onTime) return `<span class="badge ok">On time${short ? "" : " for work"}</span>`;
  const late = -p.minutesSpare;
  return `<span class="badge late">${short ? `${late} min late` : `Late for work · ${late} min`}</span>`;
}

// ---------- shared pieces ----------
const today = (n) => isoDate(n);
const selDay = (n) => state.day || today(n);

function dayBar(n) {
  const iso = selDay(n);
  const isToday = iso === today(n);
  const [y, m, d] = iso.split("-").map(Number);
  const pretty = new Date(y, m - 1, d).toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric" });
  const prev = shiftDay(state.tt, iso, -1);
  const next = shiftDay(state.tt, iso, 1);
  const min = state.tt.firstDate < today(n) ? today(n) : state.tt.firstDate;
  return `
    <div class="daybar">
      <button class="arrow" data-shift="${prev && prev >= today(n) ? prev : ""}" aria-label="Previous day" ${prev && prev >= today(n) ? "" : "disabled"}>‹</button>
      <label class="daypick">
        <span class="dl">${isToday ? "Today" : esc(dayLabel(iso, n).split(",")[0])}</span>
        <span class="dd">${esc(/^(Today|Tomorrow)$/.test(isToday ? "Today" : dayLabel(iso, n)) ? pretty : pretty.replace(/^\w+,\s*/, ""))} · change date</span>
        <input type="date" id="daypick" value="${iso}" min="${min}" max="${esc(state.tt.lastDate)}" aria-label="Pick a day">
      </label>
      <button class="arrow" data-shift="${next || ""}" aria-label="Next day" ${next ? "" : "disabled"}>›</button>
    </div>
    ${isToday ? "" : `<button class="chip today-chip" data-goto="">Back to today</button>`}`;
}

// Always-visible row of days (next 5 with trains) plus a calendar button for any date.
function dateStrip(n) {
  const sel = selDay(n);
  const days = [];
  let iso = today(n);
  if (!state.tt.days[iso]) iso = shiftDay(state.tt, iso, 1);
  while (iso && days.length < 5) { days.push(iso); iso = shiftDay(state.tt, iso, 1); }
  const label = (d) => {
    if (d === today(n)) return ["Today", ""];
    const [y, m, dd] = d.split("-").map(Number);
    const dt = new Date(y, m - 1, dd);
    return [dt.toLocaleDateString("en-CA", { weekday: "short" }), String(dd)];
  };
  const inStrip = days.includes(sel);
  const min = state.tt.firstDate < today(n) ? today(n) : state.tt.firstDate;
  const [y, m, d] = sel.split("-").map(Number);
  const selText = new Date(y, m - 1, d).toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric" });
  return `
    <div class="dstrip" role="tablist" aria-label="Day">
      ${days.map((d) => { const [a, b] = label(d); return `<button class="dchip${d === sel ? " on" : ""}" data-day="${d}"><span>${a}</span>${b ? `<b>${b}</b>` : ""}</button>`; }).join("")}
      <button class="dchip cal${inStrip ? "" : " on"}${state.calOpen ? " open" : ""}" data-cal aria-expanded="${state.calOpen}">
        ${inStrip ? `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3.5 10h17M8 3v4M16 3v4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><span>More</span>` : `<span>${esc(selText.split(", ")[1].split(" ")[0])}</span><b>${d}</b>`}
      </button>
    </div>
    ${state.calOpen ? calendarHTML(n) : ""}`;
}

// Month grid. Days with trains can be tapped; arrows switch months.
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function calendarHTML(n) {
  const sel = selDay(n), tdy = today(n);
  const [cy, cm] = (state.calMonth || sel.slice(0, 7)).split("-").map(Number);
  const first = new Date(cy, cm - 1, 1);
  const daysIn = new Date(cy, cm, 0).getDate();
  const thisMonth = tdy.slice(0, 7);
  const ym = `${cy}-${String(cm).padStart(2, "0")}`;
  const cells = [];
  for (let i = 0; i < first.getDay(); i++) cells.push(`<span class="cd empty"></span>`);
  for (let d = 1; d <= daysIn; d++) {
    const iso = `${ym}-${String(d).padStart(2, "0")}`;
    const has = Boolean(state.tt.days[iso]) && iso >= tdy;
    const cls = ["cd", has ? "has" : "off", iso === tdy ? "today" : "", iso === sel ? "sel" : ""].join(" ");
    cells.push(has ? `<button class="${cls}" data-day="${iso}">${d}</button>` : `<span class="${cls}">${d}</span>`);
  }
  const beyond = ym > state.tt.lastDate.slice(0, 7);
  const lastPretty = (() => { const [y, m, d] = state.tt.lastDate.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString("en-CA", { month: "short", day: "numeric" }); })();
  return `
    <div class="calendar">
      <div class="cal-head">
        <button class="cal-nav" data-month="-1" ${ym <= thisMonth ? "disabled" : ""} aria-label="Previous month">‹</button>
        <b>${MONTHS[cm - 1]} ${cy}</b>
        <button class="cal-nav" data-month="1" aria-label="Next month">›</button>
      </div>
      <div class="cal-grid">${["S", "M", "T", "W", "T", "F", "S"].map((w) => `<span class="cw">${w}</span>`).join("")}${cells.join("")}</div>
      <p class="cal-note">${beyond ? `GO hasn't published times for ${MONTHS[cm - 1]} yet.` : ""} GO's timetable currently runs to ${esc(lastPretty)}; it updates by itself as GO adds more.</p>
    </div>`;
}

function wireDateStrip(tab, n) {
  const view = $(`#view-${tab}`);
  view.querySelectorAll("[data-day]").forEach((b) => b.addEventListener("click", () => { state.calOpen = false; setDay(b.dataset.day, n); }));
  view.querySelector("[data-cal]")?.addEventListener("click", () => {
    state.calOpen = !state.calOpen;
    state.calMonth = selDay(n).slice(0, 7);
    render();
  });
  view.querySelectorAll("[data-month]").forEach((b) => b.addEventListener("click", () => {
    const [y, m] = (state.calMonth || selDay(n).slice(0, 7)).split("-").map(Number);
    const d = new Date(y, m - 1 + Number(b.dataset.month), 1);
    state.calMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    render();
  }));
}

function setDay(iso, n) {
  state.day = !iso || iso === today(n) ? null : iso;
  state.leaveTime.work = state.leaveTime.home = null;
  state.open.work.clear(); state.open.home.clear();
  render();
}

function wireDayBar(tab, n) {
  const view = $(`#view-${tab}`);
  view.querySelectorAll("[data-shift]").forEach((b) => b.addEventListener("click", () => b.dataset.shift && setDay(b.dataset.shift, n)));
  const dp = view.querySelector("#daypick");
  dp.addEventListener("change", () => { if (/^\d{4}-\d{2}-\d{2}$/.test(dp.value)) { dp.blur(); setDay(dp.value, n); } });
}

function modeBar(tab, n) {
  const mode = state.ui[`${tab}Mode`];
  const live = state.leaveTime[tab] === null;
  const isToday = selDay(n) === today(n);
  const leaveVal = live ? (isToday ? hhmm(n) : "") : state.leaveTime[tab];
  const target = state.ui[`${tab}Target`] || (tab === "work" ? state.settings.arriveBy : state.settings.homeArriveBy);
  const where = tab === "work" ? "home" : "work";
  const dest = tab === "work" ? "At work by" : "At Rutherford by";
  return `
    <div class="modebar">
      <div class="seg" role="radiogroup">
        <button data-mode="leave" aria-pressed="${mode === "leave"}">Leave at</button>
        <button data-mode="arrive" aria-pressed="${mode === "arrive"}">Arrive by</button>
      </div>
      <div class="when">
        ${mode === "leave"
          ? `<label for="${tab}-time">Leaving ${where}</label>
             <input id="${tab}-time" type="time" value="${leaveVal}">
             <button class="chip${live ? " on" : ""}" data-now>${isToday ? "Now" : "All day"}</button>`
          : `<label for="${tab}-time">${dest}</label>
             <input id="${tab}-time" type="time" value="${esc(target)}">`}
      </div>
    </div>`;
}

function wireModeBar(tab) {
  const view = $(`#view-${tab}`);
  view.querySelectorAll(".seg button").forEach((b) => b.addEventListener("click", () => {
    state.ui[`${tab}Mode`] = b.dataset.mode;
    state.open[tab].clear();
    save(); render();
  }));
  const input = view.querySelector(`#${tab}-time`);
  input.addEventListener("change", () => {
    if (!/^\d{2}:\d{2}$/.test(input.value)) return;
    if (state.ui[`${tab}Mode`] === "leave") state.leaveTime[tab] = input.value;
    else { state.ui[`${tab}Target`] = input.value; save(); }
    state.open[tab].clear();
    render();
  });
  view.querySelector("[data-now]")?.addEventListener("click", () => { state.leaveTime[tab] = null; render(); });
}

function wireRows(tab) {
  $(`#view-${tab}`).querySelectorAll("[data-toggle]").forEach((b) => b.addEventListener("click", () => {
    const k = b.dataset.toggle;
    const set = state.open[tab];
    set.has(k) ? set.delete(k) : set.add(k);
    render();
  }));
}

// Base time for "Leave at": now, or the chosen time on the selected day (null = whole day).
function leaveBase(tab, n) {
  const v = state.leaveTime[tab];
  const iso = selDay(n);
  if (v) return timeOn(iso, v);
  return iso === today(n) ? n : null;
}

const T = (d) => fmtTime(d).text;
const big = (d) => { const f = fmtTime(d); return `${f.hm}<small>${f.ap}</small>`; };

// "in 12 min" style countdown, only for today and within 3 hours.
function countdown(target, n) {
  const mins = Math.round((target - n) / 60000);
  if (target.toDateString() !== n.toDateString() && mins > 180) return null;
  if (mins < 0 || mins > 180) return null;
  return mins;
}

// Status chip: live info first, then on-time-for-work.
function liveChip(p) {
  if (!p.live) return "";
  if (p.live.cancelled) return `<span class="chip-s late">Cancelled</span>`;
  if (p.live.delayMin >= 1) return `<span class="chip-s late">Train ${p.live.delayMin} min late</span>`;
  return `<span class="chip-s ok">● Train on time</span>`;
}
// Live problems first; otherwise (to work) whether you'll be on time for work.
function statusChip(tab, p, short) {
  if (p.live && (p.live.cancelled || p.live.delayMin >= 1)) return liveChip(p);
  return tab === "work" ? badge(p, short) : liveChip(p);
}
const platformOf = (p) => (p.live && p.live.platform ? `Platform ${esc(p.live.platform)}` : "");

// Summary in the controls button, e.g. "Today · Leaving now".
function controlsLabel(tab, n) {
  const iso = selDay(n);
  const mode = state.ui[`${tab}Mode`];
  if (mode === "arrive") {
    const target = state.ui[`${tab}Target`] || (tab === "work" ? state.settings.arriveBy : state.settings.homeArriveBy);
    return `Arrive by ${textOf(target)}`;
  }
  const v = state.leaveTime[tab];
  return v ? `Leave at ${textOf(v)}` : iso === today(n) ? "Leaving now" : "All day";
}

const FROM = { work: "Rutherford", home: "Downsview Park" };
const TO = { work: "Downsview Park", home: "Rutherford" };
const rideMin = (p) => Math.round((p.train.arriveAt - p.train.departAt) / 60000);
// When the train actually leaves: live expected time if we have one, otherwise the schedule.
const departs = (p) => (p.live && p.live.delayMin >= 1 ? new Date(p.train.departAt.getTime() + p.live.delayMin * 60000) : p.train.departAt);
const arrives = (p) => (p.live && p.live.delayMin >= 1 ? new Date(p.train.arriveAt.getTime() + p.live.delayMin * 60000) : p.train.arriveAt);
// "Leaves in 12 min" for trains today (within 24 h); null otherwise.
function leavesIn(p, n) {
  if (p.train.serviceDate !== today(n) || (p.live && p.live.cancelled)) return null;
  return fmtCountdown(departs(p), n);
}
// The status pill GoTrack-style: live state when we have it, otherwise "Scheduled".
function trainPill(p) {
  if (p.live) {
    if (p.live.cancelled) return `<span class="pill bad">Cancelled</span>`;
    if (p.live.delayMin >= 1) return `<span class="pill bad">${p.live.delayMin} min late</span>`;
    return `<span class="pill good">On time</span>`;
  }
  return `<span class="pill sched">Scheduled</span>`;
}

function heroHTML(tab, p, n, heading) {
  const isWork = tab === "work";
  const leaveNowMode = !isWork && state.ui.homeMode === "leave" && !state.leaveTime.home && p.train.serviceDate === today(n);
  const leaveTarget = leaveNowMode ? p.latestLeave : p.leave;
  const plat = platformOf(p);
  const inTxt = leavesIn(p, n);
  const late = p.live && p.live.delayMin >= 1 && !p.live.cancelled;
  const cd = countdown(leaveTarget, n);
  const leaveWhen = cd === null ? "" : cd <= 0 ? " · now" : ` · in ${cd} min`;
  const verb = isWork ? "Leave home" : "Leave work";
  return `
    <section class="hero">
      <div class="hero-top"><span class="eyebrow">${heading}</span>${trainPill(p)}</div>
      <div class="dep">
        <div class="dep-time">${late ? `<s>${T(p.train.departAt)}</s>` : ""}<span class="cnum">${big(departs(p))}</span></div>
        ${inTxt ? `<div class="dep-in">Leaves ${inTxt === "now" ? "now" : inTxt}</div>` : ""}
      </div>
      <div class="journey">
        <div class="jstop"><span>${FROM[tab]}</span><b>${T(departs(p))}</b>${plat ? `<em>${plat}</em>` : ""}</div>
        <div class="jtrack" aria-hidden="true"><i></i><small>${rideMin(p)} min</small></div>
        <div class="jstop end"><span>${TO[tab]}</span><b>${T(arrives(p))}</b></div>
      </div>
      ${p.live && p.live.cancelled ? `<p class="hint late">This train is cancelled. Look at the next one below.</p>` : ""}
      <div class="plan">
        <div class="plan-main"><span>${verb} by</span><b>${T(leaveTarget)}<i>${leaveWhen}</i></b></div>
        ${isWork ? `<div class="plan-side"><span>At work</span><b>${T(p.arrive)}</b>${badge(p, true)}</div>` : `<div class="plan-side"><span>Back at car</span><b>${T(arrives(p))}</b></div>`}
      </div>
    </section>
      <details class="trip-steps card" ${state.stepsOpen ? "open" : ""}>
        <summary>Full trip, door to door</summary>
        ${stepsHTML(p.steps)}
      </details>
`;
}

function rowHTML(tab, p, n) {
  const isWork = tab === "work";
  const k = keyOf(p);
  const open = state.open[tab].has(k);
  const plat = platformOf(p);
  const inTxt = leavesIn(p, n);
  const late = p.live && p.live.delayMin >= 1 && !p.live.cancelled;
  return `
    <div class="trow${open ? " open" : ""}${p.live && p.live.cancelled ? " gone" : ""}">
      <button class="trow-head" data-toggle="${esc(k)}" aria-expanded="${open}">
        <span class="tdep"><span class="tt">${big(departs(p))}</span>${late ? `<s>${T(p.train.departAt)}</s>` : ""}</span>
        <span class="tmid"><b>→ ${T(arrives(p))} <em>${rideMin(p)} min</em></b><span>Leave ${isWork ? "home" : "work"} ${T(p.leave)}</span>${plat ? `<span class="tplat">${plat}</span>` : ""}</span>
        <span class="tend">${p.live ? trainPill(p) : ""}${inTxt ? `<span class="tin">${inTxt.replace(/ h /, "h ").replace(/ min$/, "m").replace(/^in (\d+)m$/, "in $1 min")}</span>` : ""}${isWork ? `<span class="twork${p.onTime ? "" : " latework"}">Work ${T(p.arrive)}</span>` : ""}</span>
      </button>
      ${open ? `<div class="trow-body">${isWork ? `<p class="rowmeta">At work ${T(p.arrive)} ${badge(p, false)}</p>` : ""}${stepsHTML(p.steps)}</div>` : ""}
    </div>`;
}

// How fresh the times are, under the list.
function freshness(tab, n) {
  const gen = new Date(state.tt.generatedAt);
  const genTxt = `${gen.toLocaleDateString("en-CA", { month: "short", day: "numeric" })} at ${T(gen)}`;
  const L = state.live[tab === "work" ? "RU" : "DW"];
  const liveLine = liveEnabled(state.settings) && selDay(n) === today(n)
    ? (L && L.data ? `Live delays from Metrolinx, updated ${T(new Date(L.data.fetchedAt))} (refreshes every 30 s).`
      : L && L.error ? `Live delays unavailable right now, showing the schedule.` : `Getting live delays…`)
    : `Live delays are off, so these are scheduled times. Turn on Live in Settings.`;
  return `<p class="fresh">${liveLine}<br>Schedule from GO Transit, downloaded ${esc(genTxt)}. The app checks for a newer one every time you open it.</p>`;
}

function renderPlans(tab, plans, heading, moreTitle, emptyText, n) {
  const view = $(`#view-${tab}`);
  const stop = tab === "work" ? "RU" : "DW";
  let liveLine = "";
  if (liveEnabled(state.settings) && selDay(n) === today(n)) {
    refreshLive(stop);
    const L = state.live[stop] || {};
    plans = applyLive(plans, L.data);
    liveLine = L.error ? `<span class="dot off"></span>Live unavailable · schedule`
      : L.data ? `<span class="dot on"></span>Live · ${T(new Date(L.data.fetchedAt))}` : `<span class="dot"></span>Loading live…`;
  } else {
    liveLine = `<span class="dot off"></span>Schedule`;
  }
  $("#status").innerHTML = liveLine;

  let html = `
    ${dateStrip(n)}
    <button class="controls" data-controls aria-expanded="${state.controlsOpen}"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>${esc(controlsLabel(tab, n))}<span class="chev">${state.controlsOpen ? "▴" : "▾"}</span></button>
    ${state.controlsOpen ? `<div class="panel">${modeBar(tab, n)}</div>` : ""}
    ${staleWarning(state.tt, n)}`;
  if (!plans.length) {
    const next = shiftDay(state.tt, selDay(n), 1);
    html += `<section class="hero empty"><p>${emptyText}</p>${next
      ? `<button class="btn primary" data-goto="${next}">See ${esc(dayLabel(next, n))} →</button>` : ""}</section>`;
  } else {
    html += heroHTML(tab, plans[0], n, heading);
    if (plans.length > 1) {
      html += `<p class="section-title">${moreTitle} from ${FROM[tab]}</p><div class="tlist">${plans.slice(1).map((p) => rowHTML(tab, p, n)).join("")}</div>`;
    }
    html += freshness(tab, n);
  }
  view.innerHTML = html;
  view.querySelector("[data-controls]").addEventListener("click", () => { state.controlsOpen = !state.controlsOpen; render(); });
  view.querySelectorAll("[data-goto]").forEach((b) => b.addEventListener("click", () => setDay(b.dataset.goto, n)));
  view.querySelector(".trip-steps")?.addEventListener("toggle", (e) => { state.stepsOpen = e.target.open; });
  wireDateStrip(tab, n);
  if (state.controlsOpen) wireModeBar(tab);
  wireRows(tab);
}

// ---------------- To work ----------------
function renderWork(n) {
  const { tt, settings, ui } = state;
  const iso = selDay(n), isToday = iso === today(n);
  if (ui.workMode === "leave") {
    const base = leaveBase("work", n);
    const plans = morningLeaveAt(tt, iso, base, settings, ROWS);
    const heading = state.leaveTime.work ? `If you leave home at ${fmtTime(base).text}`
      : isToday ? "Next train you can catch" : "First train of the day";
    renderPlans("work", plans, heading, "Later trains",
      isToday ? "No more trains from Rutherford today." : "No trains from Rutherford on this day.", n);
  } else {
    const target = ui.workTarget || settings.arriveBy;
    renderPlans("work", morningArriveBy(tt, iso, n, target, settings, ROWS),
      `Latest train to be at work by ${esc(textOf(target))}`, "Earlier trains (more slack)",
      isToday ? `No train left today gets you to work by ${esc(textOf(target))}.`
        : `No train gets you to work by ${esc(textOf(target))} on this day.`, n);
  }
}

// ---------------- Home ----------------
function renderHome(n) {
  const { tt, settings, ui } = state;
  const iso = selDay(n), isToday = iso === today(n);
  if (ui.homeMode === "leave") {
    const base = leaveBase("home", n);
    const plans = eveningLeaveAt(tt, iso, base, settings, ROWS);
    const heading = state.leaveTime.home ? `If you leave work at ${fmtTime(base).text}`
      : isToday ? "Next train you can catch" : "First train of the day";
    renderPlans("home", plans, heading, "Later trains",
      isToday ? "No more trains to Rutherford you can catch today." : "No trains to Rutherford on this day.", n);
  } else {
    const target = ui.homeTarget || settings.homeArriveBy;
    renderPlans("home", eveningArriveBy(tt, iso, n, target, settings, ROWS),
      `Latest train to reach Rutherford by ${esc(textOf(target))}`, "Earlier trains (more slack)",
      isToday ? `No train left today reaches Rutherford by ${esc(textOf(target))}.`
        : `No train reaches Rutherford by ${esc(textOf(target))} on this day.`, n);
  }
}

// ---------------- Settings ----------------
const FIELDS = [
  ["General", [
    ["arriveBy", "time", "Be at work by", "Used for On time / Late and as the morning Arrive by time"],
    ["homeArriveBy", "time", "Home at Rutherford by", "Default evening Arrive by time"],
    ["bufferMinutes", "number", "Safety buffer", "Minutes early to be on the GO platform, in case the train leaves early"],
  ]],
  ["Morning", [
    ["homeToTrain", "number", "Home → Rutherford platform", "Minutes to drive, park and get to the platform"],
    ["officeMinutes", "number", "Downsview Park → office", "Minutes for Line 1, the St George transfer, Line 2 and the walk"],
  ]],
  ["Evening", [
    ["eveToStGeorge", "number", "Office → Line 1 at St George", "Minutes to walk out, ride Line 2 west and transfer"],
    ["eveLine1", "number", "Line 1 to Downsview Park", "Minutes on Line 1 north"],
    ["eveBoard", "number", "Stairs to the GO platform", "Minutes at Downsview Park"],
  ]],
];

function renderSettings() {
  const { tt, settings } = state;
  const view = $("#view-settings");
  if (view.dataset.ready) return; // don't wipe inputs while typing
  view.dataset.ready = "1";
  const gen = tt ? new Date(tt.generatedAt).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" }) : "–";
  view.innerHTML = FIELDS.map(([group, fields]) => `
    <p class="section-title">${group}</p>
    <div class="card">${fields.map(([k, type, label, help]) => `
      <div class="field"><label for="s-${k}">${label}<small>${help}</small></label>
        ${type === "time"
          ? `<input id="s-${k}" data-key="${k}" type="time" value="${esc(settings[k])}">`
          : `<span class="num"><input id="s-${k}" data-key="${k}" type="number" min="0" max="120" inputmode="numeric" value="${esc(settings[k])}"> min</span>`}
      </div>`).join("")}
    </div>`).join("") + `
    <p class="section-title">Live times (optional)</p>
    <div class="card">
      <div class="field"><label for="s-liveOn">Use live times<small>Needs your own Metrolinx key and relay. Off = schedule only.</small></label>
        <input id="s-liveOn" data-key="liveOn" type="checkbox" ${settings.liveOn ? "checked" : ""}></div>
      <div class="field"><label for="s-liveUrl">Relay address</label>
        <input id="s-liveUrl" data-key="liveUrl" type="url" placeholder="https://…workers.dev" value="${esc(settings.liveUrl)}" style="width:190px"></div>
      <div class="field"><label for="s-liveCode">Access code</label>
        <input id="s-liveCode" data-key="liveCode" type="password" value="${esc(settings.liveCode)}" style="width:190px"></div>
    </div>
    <p class="note">Evening total: <b id="eve-total">${eveningMinutes(settings)}</b> min from the office door to the GO platform.</p>
    <div class="row" style="justify-content:flex-end"><button class="btn" id="reset">Reset to defaults</button></div>
    <p class="section-title">Timetable</p>
    <div class="card">
      <p style="margin:0 0 6px">GO Transit Barrie line, Rutherford ↔ Downsview Park. Scheduled times only (no live delays).</p>
      <p class="note" style="margin:0">Updated ${esc(gen)} · covers ${esc(tt?.firstDate || "–")} to ${esc(tt?.lastDate || "–")}. The timetable refreshes automatically every day and is saved on your phone for offline use.</p>
    </div>
    <p class="note">${esc(tt?.attribution || "")} This app is not affiliated with or endorsed by Metrolinx or the TTC. TTC times are estimates.</p>`;
  view.querySelectorAll("input[data-key]").forEach((inp) => inp.addEventListener("change", () => {
    const k = inp.dataset.key;
    if (inp.type === "checkbox") state.settings[k] = inp.checked;
    else if (inp.type === "url" || inp.type === "password") state.settings[k] = inp.value.trim();
    else if (inp.type === "time") { if (/^\d{2}:\d{2}$/.test(inp.value)) state.settings[k] = inp.value; }
    else { const v = parseInt(inp.value, 10); if (v >= 0 && v <= 180) state.settings[k] = v; }
    state.live = {};
    save();
    $("#eve-total").textContent = eveningMinutes(state.settings);
  }));
  $("#reset").addEventListener("click", () => {
    state.settings = { ...DEFAULTS };
    state.ui.workTarget = state.ui.homeTarget = null;
    save();
    delete view.dataset.ready;
    renderSettings();
  });
}

// ---------------- Shell ----------------
const TITLES = { work: "To work", home: "Home", settings: "Settings" };
const ROUTES = {
  work: `Rutherford <span class="arr">→</span> Downsview Park`,
  home: `Downsview Park <span class="arr">→</span> Rutherford`,
  settings: "Settings",
};

function render() {
  const n = now();
  if (state.day && state.day <= isoDate(n)) state.day = null; // a past day selected overnight -> today
  if (state.view === "settings") $("#status").textContent = "";
  $("#kicker").textContent = state.view === "settings" ? "" : TITLES[state.view];
  $("#title").innerHTML = ROUTES[state.view];
  $("#swap").hidden = state.view === "settings";
  for (const v of Object.keys(TITLES)) $(`#view-${v}`).hidden = v !== state.view;
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.view === state.view)));
  if (!state.tt) {
    $(`#view-${state.view}`).innerHTML = `<div class="card">Couldn't load the timetable. Connect to the internet once and reopen the app.</div>`;
    return;
  }
  // Don't redraw a tab while its time picker is being used.
  const active = document.activeElement;
  if (active && (active.type === "time" || active.type === "date") && active.closest(`#view-${state.view}`)) return;
  if (state.view === "work") renderWork(n);
  else if (state.view === "home") renderHome(n);
  else renderSettings();
}

function pickDefaultView() {
  const p = new URLSearchParams(location.search).get("tab");
  if (p && TITLES[p]) return p;
  return now().getHours() >= 12 ? "home" : "work"; // afternoon: open on Home
}

document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => {
  state.view = b.dataset.view;
  if (state.view !== "settings") delete $("#view-settings").dataset.ready;
  render();
  window.scrollTo({ top: 0 });
}));

$("#swap").addEventListener("click", () => {
  state.view = state.view === "work" ? "home" : "work";
  render();
  window.scrollTo({ top: 0 });
});

document.addEventListener("visibilitychange", () => { if (!document.hidden) render(); });
setInterval(render, 20000);

(async () => {
  const q = new URLSearchParams(location.search);
  if (q.get("mode")) state.ui.workMode = state.ui.homeMode = q.get("mode"); // for testing
  state.view = pickDefaultView();
  state.tt = await loadTimetable();
  render();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
