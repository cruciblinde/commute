# Live times relay (optional)

The app works fine on GO's schedule alone. This folder is only for adding **live delays and
cancellations** once you have a free Metrolinx Open Data API key
([apply here](https://api.openmetrolinx.com/OpenDataAPI/Help/Registration/en)).

## Why a relay?

The repo and the app are public, so the key can't go in them: anyone could copy it, and
Metrolinx disables keys that get overused. The relay is a tiny free Cloudflare Worker that:

- keeps the key secret (stored in Cloudflare, never in this repo),
- only answers apps that send your **access code** (so friends' copies stay schedule-only),
- only asks Metrolinx about Rutherford (RU) and Downsview Park (DW), Barrie line only,
- caches answers for 30 seconds, so Metrolinx sees at most about 2 calls a minute per station.

Cloudflare's free plan allows 100,000 requests a day; this uses a few hundred.

## Setup (once the key arrives, about 10 minutes, all in the browser)

1. Sign up free at https://dash.cloudflare.com/sign-up (no card needed for Workers).
2. In the left menu: **Compute (Workers)** → **Workers & Pages** → **Create** → **Create Worker**.
   Name it `commute-live`, click **Deploy**.
3. Click **Edit code**, delete everything, paste the contents of [`src/index.js`](src/index.js), click **Deploy**.
4. Go back to the worker → **Settings** → **Variables and Secrets** → **Add**:
   - Type **Secret**, name `METROLINX_KEY`, value = your Metrolinx key.
   - Type **Secret**, name `ACCESS_CODE`, value = any password you make up.
5. Copy the worker's address (looks like `https://commute-live.<you>.workers.dev`).
6. On your phone, in the app: **Settings → Live times** → paste the address and your access code,
   and switch **Use live times** on.

## What the app does with it

- Shows "Live: on time", "Live: 3 min late · expected 7:53 am" or "Cancelled" on each train today.
- Leave-by times stay based on the **schedule minus the safety buffer**: a delay can shrink,
  so the app never tells you to leave later because a train is running late.
- If the relay can't be reached (or you're underground), it quietly falls back to the schedule.

## Endpoint

`GET /live?stop=RU|DW` with header `X-Access-Code: <ACCESS_CODE>` returns:

```json
{ "ok": true, "stop": "RU", "fetchedAt": "2026-12-14T12:41:10Z",
  "trains": [{ "trip": "6108", "direction": "S", "scheduled": "07:50", "expected": "07:53",
               "delayMin": 3, "cancelled": false, "platform": "2", "status": "" }] }
```

`trip` matches the number at the end of the timetable's trip ids (`20261214-BR-6108`).

Sources used: Metrolinx `Stop/NextService/{stop}` and `ServiceUpdate/Exceptions/Train`.
The field names in `normalize()` follow the Open Data API spec and will be checked against a
real response with the first key.
