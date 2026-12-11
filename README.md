# Commute

A free, offline-capable web app for one commute: **GO Barrie line between Rutherford GO and
Downsview Park GO**, plus TTC Line 1 / Line 2 to and from 2 Bloor St W.

**Open it:** https://cruciblinde.github.io/commute/

- **To work**: next train from Rutherford, a step-by-step trip with times, the latest train that
  still gets you in by 8:50, and On time / Late for every morning train.
- **Home**: a big "Leave work by" time for the next Downsview Park train you can still catch,
  the step-by-step trip home, and the backup train with its Rutherford arrival.
- **Settings**: arrive-by time and the Downsview Park ↔ office minutes (default 32).
  Saved on the phone only.

Scheduled times only: there is no live data and no API key. The TTC part is a fixed estimate.

## Add it to an iPhone home screen

1. Open https://cruciblinde.github.io/commute/ in **Safari**.
2. Tap the **Share** button (square with an arrow), then **Add to Home Screen**, then **Add**.
3. Open it once while online. After that it works underground with no signal.

## How it works

| File | What it is |
|---|---|
| `index.html`, `style.css`, `app.js` | The app (plain HTML/CSS/JS, no build step). |
| `logic.js` | Trip maths (no UI), shared with the tests. |
| `sw.js` | Service worker: offline support. Bump `VERSION` when app files change. |
| `timetable.json` | Barrie line trains, Rutherford ↔ Downsview Park. Format: [docs/TIMETABLE_FORMAT.md](docs/TIMETABLE_FORMAT.md). |
| `scripts/build_timetable.py` | Turns GO's GTFS zip into `timetable.json` (Python standard library only). |
| `.github/workflows/update-timetable.yml` | Runs daily: downloads GO's GTFS, runs the tests, rebuilds and commits `timetable.json` if it changed. |
| `.github/workflows/inspect.yml` | Manual diagnostics: prints what GO's feed says for given dates. |

Tests: `python3 -m unittest discover -s tests` and `TZ=America/Toronto node --test tests/logic.test.mjs`.

## Data

Timetable data used with permission of Metrolinx, from GO Transit's
[open data](https://www.gotransit.com/en/partner-with-us/software-developers) (GTFS).
Metrolinx makes no warranties about the accuracy or currency of the data.
This app is not affiliated with or endorsed by Metrolinx or the TTC.
