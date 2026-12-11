#!/usr/bin/env python3
"""Build timetable.json for the Barrie line commute (Rutherford GO <-> Downsview Park GO)
from GO Transit's official GTFS feed.

Usage:
    python3 scripts/build_timetable.py GO-GTFS.zip timetable.json [--start YYYY-MM-DD] [--days 120]

Only the Python standard library is used, so it runs anywhere for free
(locally or in GitHub Actions). The output format is documented in docs/TIMETABLE_FORMAT.md.
"""
import argparse
import csv
import datetime as dt
import io
import json
import sys
import zipfile
from zoneinfo import ZoneInfo

TZ = ZoneInfo("America/Toronto")
SOURCE_URL = "https://assets.metrolinx.com/raw/upload/Documents/Metrolinx/Open%20Data/GO-GTFS.zip"
ATTRIBUTION = ("Timetable data used with permission of Metrolinx (GO Transit open data). "
               "Metrolinx makes no warranties about the accuracy or currency of the data.")

STATIONS = {
    "rutherford": {"codes": {"RU"}, "name_hint": "rutherford"},
    "downsviewPark": {"codes": {"DW"}, "name_hint": "downsview park"},
}


def read_csv(zf, name):
    """Return list of dict rows for a file inside the zip (found at any folder depth), or [] if absent."""
    match = [n for n in zf.namelist() if n.split("/")[-1] == name]
    if not match:
        return []
    with zf.open(match[0]) as f:
        text = io.TextIOWrapper(f, encoding="utf-8-sig", newline="")
        return [{k.strip(): (v or "").strip() for k, v in row.items() if k} for row in csv.DictReader(text)]


def hhmm(t):
    """GTFS 'H:MM:SS' (hours may be >= 24) -> 'HH:MM'. Seconds are dropped."""
    h, m, _ = t.split(":")
    return f"{int(h):02d}:{int(m):02d}"


def minutes(t):
    h, m = t.split(":")[:2]
    return int(h) * 60 + int(m)


def find_barrie_routes(routes):
    ids = set()
    for r in routes:
        short = r.get("route_short_name", "").upper()
        long_ = r.get("route_long_name", "").lower()
        rtype = r.get("route_type", "")
        is_rail = rtype in ("2", "100", "101", "102", "106", "109")
        if is_rail and (short == "BR" or "barrie" in long_):
            ids.add(r["route_id"])
    return ids


def find_station_stop_ids(stops):
    """Map our station keys -> set of GTFS stop_ids (station code, child platforms, or name match)."""
    result = {}
    for key, spec in STATIONS.items():
        # Prefer GO's station code (e.g. RU). Only fall back to the name if the code is missing,
        # and then only train stations ("... GO", not "... GO Bus" or street stops).
        ids = {s["stop_id"] for s in stops if s["stop_id"].upper() in spec["codes"]}
        if not ids:
            ids = {s["stop_id"] for s in stops
                   if s.get("stop_name", "").lower() == spec["name_hint"] + " go"}
        # include child platforms of matched parent stations
        ids |= {s["stop_id"] for s in stops if s.get("parent_station") in ids}
        if not ids:
            sys.exit(f"Could not find station '{key}' in stops.txt")
        result[key] = ids
    return result


def service_dates(calendar, calendar_dates, start, end):
    """Return {service_id: set(date)} for dates in [start, end]."""
    out = {}
    for c in calendar:
        s = dt.datetime.strptime(c["start_date"], "%Y%m%d").date()
        e = dt.datetime.strptime(c["end_date"], "%Y%m%d").date()
        days = [c[d] == "1" for d in ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")]
        d = max(s, start)
        while d <= min(e, end):
            if days[d.weekday()]:
                out.setdefault(c["service_id"], set()).add(d)
            d += dt.timedelta(days=1)
    for cd in calendar_dates:
        d = dt.datetime.strptime(cd["date"], "%Y%m%d").date()
        if not (start <= d <= end):
            continue
        if cd["exception_type"] == "1":
            out.setdefault(cd["service_id"], set()).add(d)
        elif cd["exception_type"] == "2":
            out.get(cd["service_id"], set()).discard(d)
    return out


def build(zip_path, start, n_days):
    end = start + dt.timedelta(days=n_days - 1)
    with zipfile.ZipFile(zip_path) as zf:
        routes = read_csv(zf, "routes.txt")
        trips = read_csv(zf, "trips.txt")
        stops = read_csv(zf, "stops.txt")
        calendar = read_csv(zf, "calendar.txt")
        calendar_dates = read_csv(zf, "calendar_dates.txt")
        feed_info = read_csv(zf, "feed_info.txt")
        route_ids = find_barrie_routes(routes)
        if not route_ids:
            sys.exit("No Barrie line train route found in routes.txt")
        trip_by_id = {t["trip_id"]: t for t in trips if t["route_id"] in route_ids}
        station_ids = find_station_stop_ids(stops)
        stop_to_station = {sid: key for key, ids in station_ids.items() for sid in ids}

        # trip_id -> {station_key: (stop_sequence, arrival, departure)}
        visits = {}
        match = [n for n in zf.namelist() if n.split("/")[-1] == "stop_times.txt"]
        with zf.open(match[0]) as f:
            for row in csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig", newline="")):
                row = {k.strip(): (v or "").strip() for k, v in row.items() if k}
                tid = row["trip_id"]
                if tid not in trip_by_id:
                    continue
                key = stop_to_station.get(row["stop_id"])
                if not key:
                    continue
                # pickup_type/drop_off_type 1 = no pickup / no drop-off at this stop
                visits.setdefault(tid, {})[key] = (
                    int(row["stop_sequence"]),
                    row.get("arrival_time") or row.get("departure_time"),
                    row.get("departure_time") or row.get("arrival_time"),
                    row.get("pickup_type", "0") or "0",
                    row.get("drop_off_type", "0") or "0",
                )

    # Build per-service train lists
    per_service = {}
    for tid, v in visits.items():
        if "rutherford" not in v or "downsviewPark" not in v:
            continue
        ru, dw = v["rutherford"], v["downsviewPark"]
        trip = trip_by_id[tid]
        if ru[0] < dw[0]:
            direction, board, alight = "southbound", ru, dw
        else:
            direction, board, alight = "northbound", dw, ru
        if board[3] == "1" or alight[4] == "1":
            continue  # can't board or can't get off
        train = {
            "depart": hhmm(board[2]),
            "arrive": hhmm(alight[1]),
            "headsign": trip.get("trip_headsign", ""),
            "trip": tid,
        }
        per_service.setdefault(trip["service_id"], {"southbound": [], "northbound": []})[direction].append(train)

    dates_by_service = service_dates(calendar, calendar_dates, start, end)

    # Combine all services running on each date, then dedupe identical days into "schedules"
    day_trains = {}
    for sid, trains in per_service.items():
        for d in dates_by_service.get(sid, ()):
            day = day_trains.setdefault(d, {"southbound": [], "northbound": []})
            day["southbound"] += trains["southbound"]
            day["northbound"] += trains["northbound"]

    schedules, sched_key_by_sig, days = {}, {}, {}
    for d in sorted(day_trains):
        day = day_trains[d]
        for direction in day:
            uniq = {(t["depart"], t["arrive"]): t for t in day[direction]}
            day[direction] = sorted(uniq.values(), key=lambda t: (minutes(t["depart"]), minutes(t["arrive"])))
        sig = json.dumps([[(t["depart"], t["arrive"]) for t in day[k]] for k in ("southbound", "northbound")])
        if sig not in sched_key_by_sig:
            key = f"S{len(schedules) + 1}"
            sched_key_by_sig[sig] = key
            schedules[key] = {"southbound": day["southbound"], "northbound": day["northbound"]}
        days[d.isoformat()] = sched_key_by_sig[sig]

    if not days:
        sys.exit("No Barrie line trains found between Rutherford and Downsview Park in the date range")

    fi = feed_info[0] if feed_info else {}
    return {
        "format": "commute-timetable",
        "version": 1,
        "generatedAt": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "timezone": "America/Toronto",
        "line": "Barrie",
        "stations": {
            "rutherford": {"name": "Rutherford GO", "stopIds": sorted(station_ids["rutherford"])},
            "downsviewPark": {"name": "Downsview Park GO", "stopIds": sorted(station_ids["downsviewPark"])},
        },
        "directions": {
            "southbound": "Rutherford GO -> Downsview Park GO (toward Union). depart = at Rutherford, arrive = at Downsview Park",
            "northbound": "Downsview Park GO -> Rutherford GO (toward Barrie). depart = at Downsview Park, arrive = at Rutherford",
        },
        "firstDate": min(days),
        "lastDate": max(days),
        "source": {
            "url": SOURCE_URL,
            "feedVersion": fi.get("feed_version", ""),
            "feedStart": fi.get("feed_start_date", ""),
            "feedEnd": fi.get("feed_end_date", ""),
        },
        "attribution": ATTRIBUTION,
        "days": days,
        "schedules": schedules,
    }


def main():
    p = argparse.ArgumentParser()
    p.add_argument("gtfs_zip")
    p.add_argument("output")
    p.add_argument("--start", help="first date (YYYY-MM-DD), default: yesterday in Toronto")
    p.add_argument("--days", type=int, default=120)
    a = p.parse_args()
    start = (dt.date.fromisoformat(a.start) if a.start
             else dt.datetime.now(TZ).date() - dt.timedelta(days=1))
    data = build(a.gtfs_zip, start, a.days)
    with open(a.output, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1, ensure_ascii=False)
        f.write("\n")
    n = {k: (len(v["southbound"]), len(v["northbound"])) for k, v in data["schedules"].items()}
    print(f"Wrote {a.output}: {len(data['days'])} days {data['firstDate']}..{data['lastDate']}, "
          f"schedules (south, north): {n}")


if __name__ == "__main__":
    main()
