import {
  DEFAULTS, trainsFrom, morningTrip, commuteDay, morningList, eveningOptions,
  fmtTime, fmtCountdown, dayLabel, isoDate, isWorkDay,
} from "./logic.js";

const SETTINGS_KEY = "commute.settings.v1";
const CACHE_KEY = "commute.timetable.v1";

const state = {
  tt: null,
  view: "work",
  selectedWork: null,   // trip id chosen in the morning list
  selectedHome: null,   // trip id chosen in the evening list
  settings: loadSettings(),
};

function loadSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") };
  } catch {
    return { ...DEFAULTS };
  }
}
function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
}

// Allow tests/screenshots to pin the clock: ?now=2026-12-14T07:20
function now() {
  const p = new URLSearchParams(location.search).get("now");
  return p ? new Date(p) : new Date();
}

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const timeHTML = (d) => { const f = fmtTime(d); return `${f.hm}<small>${f.ap}</small>`; };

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
  const today = isoDate(n);
  if (today > tt.lastDate) return `<div class="warn">The saved timetable ends on ${esc(tt.lastDate)}. Open the app with a connection to update it.</div>`;
  return "";
}

function stepsHTML(steps) {
  return `<ol class="steps">${steps.map((s, i) => `
    <li class="step ${s.kind}${i === 0 ? " first" : ""}">
      <div class="t">${fmtTime(s.time).hm}<small>${fmtTime(s.time).ap}</small></div>
      <div class="rail"><span class="dot"></span></div>
      <div class="what"><b>${esc(s.title)}</b>${s.detail ? `<span>${esc(s.detail)}</span>` : ""}</div>
    </li>`).join("")}</ol>`;
}

function badge(trip, workDay, short = false) {
  if (!workDay) return `<span class="badge neutral">No work this day</span>`;
  if (trip.train.departAt.getHours() >= 12) return ""; // afternoon/evening train: on-time label doesn't apply
  if (trip.onTime) return `<span class="badge ok">On time${short ? "" : " for work"}</span>`;
  const late = -trip.minutesSpare;
  return `<span class="badge late">Late${short ? "" : " for work"}${late > 0 ? ` · ${late} min` : ""}</span>`;
}

// ---------------- To work ----------------
function renderWork(n) {
  const { tt, settings } = state;
  const view = $("#view-work");
  const next = trainsFrom(tt, n, "southbound").find((t) => t.departAt >= n);
  const day = commuteDay(tt, n, settings);
  const arriveBy = fmtTime(new Date(2000, 0, 1, 0, Number(settings.arriveBy.slice(0, 2)) * 60 + Number(settings.arriveBy.slice(3)))).text;

  let html = staleWarning(tt, n);

  if (!next) {
    view.innerHTML = html + `<div class="card">No upcoming trains in the saved timetable.</div>`;
    return;
  }

  // Which train's trip to show: one tapped in the list, else the next train.
  let selected = morningTrip(next, settings);
  if (state.selectedWork && day) {
    const pick = day.trips.find((t) => t.train.trip === state.selectedWork && t.train.departAt >= n);
    if (pick) selected = pick;
  }
  const isNext = selected.train.trip === next.trip && selected.train.serviceDate === next.serviceDate;
  const workDay = isWorkDay(selected.train.serviceDate, settings);
  const cd = fmtCountdown(selected.train.departAt, n);

  html += `
    <div class="card hero">
      <div class="row"><p class="label">${isNext ? "Next train from Rutherford" : "Selected train"}</p>${badge(selected, workDay)}</div>
      <div class="big">${timeHTML(selected.train.departAt)}</div>
      <div class="sub">${cd ? `<span class="countdown">Leaves ${cd}</span> · ` : `${esc(dayLabel(selected.train.serviceDate, n))} · `}At work <b>${fmtTime(selected.atWork).text}</b></div>
    </div>
    <div class="card">${stepsHTML(selected.steps)}</div>`;

  if (day) {
    const list = morningList(day);
    html += `
      <p class="section-title">${esc(dayLabel(day.iso, n))} morning · in by ${esc(arriveBy)}</p>
      <div class="card hero">
        <p class="label">Latest train that gets you in on time</p>
        <div class="row"><div class="big" style="font-size:44px">${timeHTML(day.latest.train.departAt)}</div><span class="badge ok">${day.latest.minutesSpare} min spare</span></div>
        <div class="sub">Downsview Park ${fmtTime(day.latest.train.arriveAt).text} · At work <b>${fmtTime(day.latest.atWork).text}</b></div>
      </div>
      <div class="list">${list.map((t) => {
        const past = t.train.departAt < n;
        const sel = t === selected || (t.train.trip === selected.train.trip && t.train.serviceDate === selected.train.serviceDate);
        return `<button class="item${sel ? " selected" : ""}${t === day.latest ? " star" : ""}" data-trip="${esc(t.train.trip)}" ${past ? "disabled style=\"opacity:.45\"" : ""}>
          <span class="main">${fmtTime(t.train.departAt).text}<span class="arrow">→</span>work ${fmtTime(t.atWork).text}</span>
          <span class="meta">Downsview Park ${fmtTime(t.train.arriveAt).text}</span>
          ${badge(t, true, true)}
        </button>`;
      }).join("")}</div>
      <p class="note">Tap a train to see its trip. Times are GO's schedule plus your ${settings.officeMinutes}-minute Downsview Park → office estimate.</p>`;
  }
  view.innerHTML = html;
  view.querySelectorAll(".item[data-trip]").forEach((b) => b.addEventListener("click", () => {
    state.selectedWork = b.dataset.trip;
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }));
}

// ---------------- Home ----------------
function renderHome(n) {
  const { tt, settings } = state;
  const view = $("#view-home");
  const opts = eveningOptions(tt, n, settings, 8);
  let html = staleWarning(tt, n);
  if (!opts.length) {
    view.innerHTML = html + `<div class="card">No upcoming trains in the saved timetable.</div>`;
    return;
  }
  let idx = Math.max(0, opts.findIndex((o) => o.train.trip === state.selectedHome));
  const main = opts[idx];
  const backup = opts[idx + 1];
  const cd = fmtCountdown(main.leaveWork, n);
  const label = dayLabel(main.train.serviceDate, n);

  html += `
    <div class="card hero">
      <p class="label">Leave work by${label === "Today" ? "" : ` · ${esc(label)}`}</p>
      <div class="big">${timeHTML(main.leaveWork)}</div>
      <div class="sub">${cd ? `<span class="countdown">${cd}</span> · ` : ""}${fmtTime(main.train.departAt).text} train from Downsview Park · Rutherford <b>${fmtTime(main.home).text}</b></div>
    </div>
    <div class="card">${stepsHTML(main.steps)}</div>`;
  if (backup) {
    html += `
      <div class="card hero">
        <p class="label">Backup train</p>
        <div class="row"><div><div class="big" style="font-size:40px">${timeHTML(backup.train.departAt)}</div>
        <div class="sub">Leave work by <b>${fmtTime(backup.leaveWork).text}</b> · Rutherford <b>${fmtTime(backup.home).text}</b></div></div></div>
      </div>`;
  }
  html += `<p class="section-title">Later trains from Downsview Park</p>
    <div class="list">${opts.map((o, i) => `
      <button class="item${i === idx ? " selected" : ""}" data-trip="${esc(o.train.trip)}">
        <span class="main">${fmtTime(o.train.departAt).text}<span class="arrow">→</span>Rutherford ${fmtTime(o.home).text}</span>
        <span class="meta">Leave work by ${fmtTime(o.leaveWork).text}${dayLabel(o.train.serviceDate, n) !== "Today" ? ` · ${esc(dayLabel(o.train.serviceDate, n))}` : ""}</span>
      </button>`).join("")}</div>
    <p class="note">Tap a train to plan around it. "Leave work by" is the train time minus your ${settings.officeMinutes}-minute office → Downsview Park estimate.</p>`;
  view.innerHTML = html;
  view.querySelectorAll(".item[data-trip]").forEach((b) => b.addEventListener("click", () => {
    state.selectedHome = b.dataset.trip;
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }));
}

// ---------------- Settings ----------------
function renderSettings() {
  const { tt, settings } = state;
  const view = $("#view-settings");
  if (view.dataset.ready) return; // don't wipe inputs while typing
  view.dataset.ready = "1";
  const gen = tt ? new Date(tt.generatedAt).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" }) : "–";
  view.innerHTML = `
    <div class="card">
      <div class="field"><label for="arriveBy">Be at work by<small>Used for On time / Late</small></label>
        <input id="arriveBy" type="time" value="${esc(settings.arriveBy)}"></div>
      <div class="field"><label for="officeMinutes">Downsview Park ↔ office<small>Minutes each way: Line 1, St George transfer, Line 2 and walking</small></label>
        <input id="officeMinutes" type="number" min="5" max="120" inputmode="numeric" value="${esc(settings.officeMinutes)}"></div>
      <div class="field"><span></span><button class="btn" id="reset">Reset to defaults</button></div>
    </div>
    <p class="section-title">Timetable</p>
    <div class="card">
      <p style="margin:0 0 6px">GO Transit Barrie line, Rutherford ↔ Downsview Park. Scheduled times only (no live delays).</p>
      <p class="note" style="margin:0">Updated ${esc(gen)} · covers ${esc(tt?.firstDate || "–")} to ${esc(tt?.lastDate || "–")}. The timetable refreshes automatically every day and is saved on your phone for offline use.</p>
    </div>
    <p class="note">${esc(tt?.attribution || "")} This app is not affiliated with or endorsed by Metrolinx or the TTC. TTC times are fixed estimates.</p>`;
  const onChange = () => {
    const ab = $("#arriveBy").value;
    const om = parseInt($("#officeMinutes").value, 10);
    if (/^\d{2}:\d{2}$/.test(ab)) state.settings.arriveBy = ab;
    if (om >= 1 && om <= 180) state.settings.officeMinutes = om;
    saveSettings();
  };
  $("#arriveBy").addEventListener("change", onChange);
  $("#officeMinutes").addEventListener("input", onChange);
  $("#reset").addEventListener("click", () => {
    state.settings = { ...DEFAULTS };
    saveSettings();
    delete view.dataset.ready;
    renderSettings();
  });
}

// ---------------- Shell ----------------
const TITLES = { work: "To work", home: "Home", settings: "Settings" };

function render() {
  const n = now();
  $("#clock").textContent = fmtTime(n).text;
  $("#title").textContent = TITLES[state.view];
  for (const v of Object.keys(TITLES)) $(`#view-${v}`).hidden = v !== state.view;
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.view === state.view)));
  if (!state.tt) {
    $(`#view-${state.view}`).innerHTML = `<div class="card">Couldn't load the timetable. Connect to the internet once and reopen the app.</div>`;
    return;
  }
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

document.addEventListener("visibilitychange", () => { if (!document.hidden) render(); });
setInterval(render, 20000);

(async () => {
  state.view = pickDefaultView();
  state.tt = await loadTimetable();
  render();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
