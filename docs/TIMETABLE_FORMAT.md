# `timetable.json` format (version 1)

`timetable.json` is built every day by a GitHub Action from GO Transit's official
GTFS feed. It only contains **Barrie line trains between Rutherford GO and Downsview Park GO**.
Anything (this app, or a future Troy-OS "next train" card) can read it from:

```
https://cruciblinde.github.io/commute/timetable.json
```

GitHub Pages sends it with `Access-Control-Allow-Origin: *`, so a page on another site can `fetch()` it.

## Top level

| Key | Example | Meaning |
|---|---|---|
| `format` | `"commute-timetable"` | Always this string. Check it before reading. |
| `version` | `1` | Bumped only if the format changes in a breaking way. |
| `generatedAt` | `"2026-12-11T21:39:21Z"` | When the file was built (UTC). |
| `timezone` | `"America/Toronto"` | All train times are Toronto local time. |
| `line` | `"Barrie"` | |
| `stations` | `{ "rutherford": {...}, "downsviewPark": {...} }` | Display names and GTFS stop ids. |
| `directions` | | Plain-English description of the two directions. |
| `firstDate` / `lastDate` | `"2026-12-10"` / `"2027-01-01"` | Date range covered (`YYYY-MM-DD`). |
| `source` | `{ "url", "feedVersion", "feedStart", "feedEnd" }` | Which GO feed it came from. |
| `attribution` | | Text that must be shown wherever the data is shown (Metrolinx licence). |
| `days` | `{ "2026-12-14": "S1", ... }` | Every date in the range → the schedule that runs that day. |
| `schedules` | `{ "S1": { "southbound": [...], "northbound": [...] } }` | Train lists. Identical days share one schedule, which keeps the file small. |

A date that is missing from `days` has no trains.

## Directions

- `southbound`: **Rutherford → Downsview Park** (toward Union, the morning trip).
  `depart` is the time at Rutherford, `arrive` is the time at Downsview Park.
- `northbound`: **Downsview Park → Rutherford** (toward Barrie, the evening trip).
  `depart` is the time at Downsview Park, `arrive` is the time at Rutherford.

## A train

```json
{ "depart": "07:50", "arrive": "07:59", "headsign": "BR - Union Station GO", "trip": "20261214-BR-6108" }
```

- `depart`, `arrive`: `"HH:MM"`, 24-hour, Toronto time, sorted by `depart`.
  **Hours can be 24 or more** for trains after midnight that belong to the previous day's
  service (GTFS convention): `"24:10"` on `2026-12-11` means 12:10 a.m. on 2026-12-12.
- `headsign`: where the train is going, as GO labels it.
- `trip`: GO's trip id (useful for debugging only; it changes between feeds).

## Reading it (JavaScript)

```js
const tt = await (await fetch("https://cruciblinde.github.io/commute/timetable.json")).json();

// Next train in a direction, from "now". Looks at yesterday too, for after-midnight trains.
function nextTrain(tt, direction, now = new Date()) {
  for (let i = -1; i <= 7; i++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const iso = day.toLocaleDateString("en-CA"); // YYYY-MM-DD
    const key = tt.days[iso];
    if (!key) continue;
    for (const t of tt.schedules[key][direction]) {
      const [h, m] = t.depart.split(":").map(Number);
      const departAt = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m); // h >= 24 rolls over
      if (departAt >= now) return { ...t, departAt };
    }
  }
  return null;
}

nextTrain(tt, "southbound"); // next train from Rutherford
nextTrain(tt, "northbound"); // next train from Downsview Park
```

This assumes the device clock is in Toronto time, which is true for the people using this app.
