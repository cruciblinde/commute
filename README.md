# Commute

A free, offline-capable web app for one commute: **GO Barrie line between Rutherford GO and
Downsview Park GO**, plus TTC Line 1 / Line 2 to and from 2 Bloor St W.

**Open it:** https://cruciblinde.github.io/commute/

- **To work** and **Home** each have a **Leave at / Arrive by** switch.
  - *Leave at* (now, or a time you pick): the next train you can catch, with a leave-by time,
    the full step-by-step trip and your arrival time. The following 4 trains are collapsed below; tap to open.
  - *Arrive by* (8:50 at work, or a time at Rutherford): the latest train that gets you there,
    then earlier options.
- A **day picker** at the top (arrows or tap for a calendar) shows one day at a time.
- Morning trains are marked **On time / Late for work**.
- Every plan puts you on the GO platform a few minutes (default 2) **before** the scheduled
  departure, in case the train leaves early.
- **Settings**: every timing (home → platform 20, Downsview Park → office 32, office → Line 1 at
  St George 10, Line 1 30, stairs 3, buffer 2, arrive-by times). Saved on the phone only.

Scheduled times by default: no API key needed. Optional live delays for your own copy are prepared in [worker/](worker/README.md) (off by default). The TTC part is a fixed estimate.

## Add it to an iPhone home screen

1. Open https://cruciblinde.github.io/commute/ in **Safari**.
2. Tap the **Share** button (square with an arrow), then **Add to Home Screen**, then **Add**.
3. Open it once while online. After that it works underground with no signal.

## How it works

| File | What it is |
|---|---|
| `index.html`, `style.css`, `app.js` | The app (plain HTML/CSS/JS, no build step). |
| `logic.js` | Trip maths (no UI), shared with the tests. |
| `live.js`, `worker/` | Optional live times via a private relay that holds the Metrolinx key (off by default). |
| `sw.js` | Service worker: offline support. Bump `VERSION` when app files change. |
| `timetable.json` | Barrie line trains, Rutherford ↔ Downsview Park. Format: [docs/TIMETABLE_FORMAT.md](docs/TIMETABLE_FORMAT.md). |
| `scripts/build_timetable.py` | Turns GO's GTFS zip into `timetable.json` (Python standard library only). |
| `.github/workflows/update-timetable.yml` | Runs daily: downloads GO's GTFS, runs the tests, rebuilds and commits `timetable.json` if it changed. |
| `.github/workflows/inspect.yml` | Manual diagnostics: prints what GO's feed says for given dates. |

Tests: `python3 -m unittest discover -s tests` and `TZ=America/Toronto node --test tests/logic.test.mjs tests/live.test.mjs`.

## Data

Timetable data used with permission of Metrolinx, from GO Transit's
[open data](https://www.gotransit.com/en/partner-with-us/software-developers) (GTFS).
Metrolinx makes no warranties about the accuracy or currency of the data.
This app is not affiliated with or endorsed by Metrolinx or the TTC.
