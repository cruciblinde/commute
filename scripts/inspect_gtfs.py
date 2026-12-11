#!/usr/bin/env python3
"""Diagnostics: print what the GO GTFS feed contains for Rutherford / Downsview Park on given dates.
Usage: python3 scripts/inspect_gtfs.py GO-GTFS.zip 2026-12-12 [2026-12-14 ...]"""
import csv, io, sys, zipfile, datetime as dt
from collections import defaultdict

zf = zipfile.ZipFile(sys.argv[1])
def rows(name):
    m = [n for n in zf.namelist() if n.split("/")[-1] == name]
    if not m: return []
    return list(csv.DictReader(io.TextIOWrapper(zf.open(m[0]), encoding="utf-8-sig")))

print("FILES:", zf.namelist())
routes = {r["route_id"]: r for r in rows("routes.txt")}
for r in routes.values():
    if "barrie" in (r.get("route_long_name","")+r.get("route_short_name","")).lower() or r.get("route_short_name") in ("BR","65","68"):
        print("ROUTE", r)
stops = rows("stops.txt")
for s in stops:
    n = s.get("stop_name","").lower()
    if "rutherford" in n or "downsview" in n:
        print("STOP", s)
dates = [d.replace("-","") for d in sys.argv[2:]]
svc = defaultdict(set)
for c in rows("calendar_dates.txt"):
    if c["exception_type"] == "1": svc[c["date"]].add(c["service_id"])
print("calendar.txt rows:", len(rows("calendar.txt")))
trips = {t["trip_id"]: t for t in rows("trips.txt")}
want = {"RU","DW"}
st = defaultdict(list)
for r in rows("stop_times.txt"):
    if r["stop_id"] in want:
        st[r["trip_id"]].append(r)
for d in dates:
    print("\n=== DATE", d, "services:", sorted(svc[d])[:20])
    out = []
    for tid, lst in st.items():
        t = trips[tid]
        if t["service_id"] not in svc[d]: continue
        rt = routes[t["route_id"]]
        out.append((min(x["departure_time"] for x in lst), rt["route_short_name"], rt["route_type"], tid, t.get("trip_headsign"),
                    " ".join(f'{x["stop_id"]}@{x["departure_time"]}(seq{x["stop_sequence"]},pu{x.get("pickup_type","")},do{x.get("drop_off_type","")})' for x in lst)))
    for o in sorted(out): print(*o)
