"""Tests for scripts/build_timetable.py using a small fake GTFS feed.
Run: python3 -m unittest discover -s tests
"""
import datetime as dt
import io
import os
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import build_timetable as bt  # noqa: E402

FILES = {
    "routes.txt": "route_id,route_short_name,route_long_name,route_type\n"
                  "01-BR,BR,Barrie,2\n01-LW,LW,Lakeshore West,2\n01-BRB,BR,Barrie bus,3\n",
    "stops.txt": "stop_id,stop_name,parent_station\nRU,Rutherford GO,\nDW,Downsview Park GO,\nUN,Union Station GO,\nAU,Aurora GO,\n",
    "calendar_dates.txt": "service_id,date,exception_type\n"
                          "WK,20261214,1\nWK,20261215,1\nSA,20261219,1\n",
    "trips.txt": "route_id,service_id,trip_id,trip_headsign\n"
                 "01-BR,WK,s1,Union Station\n01-BR,WK,s2,Union Station\n01-BR,WK,n1,Aurora\n"
                 "01-BR,WK,short,Union Station\n01-LW,WK,lw,Aldershot\n01-BR,SA,s3,Union Station\n"
                 "01-BR,WK,late,Aurora\n",
    "stop_times.txt": "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n"
                      "s1,07:00:00,07:00:00,AU,1\ns1,07:12:00,07:12:00,RU,2\ns1,07:23:00,07:23:00,DW,3\ns1,07:50:00,07:50:00,UN,4\n"
                      "s2,06:42:00,06:42:00,RU,1\ns2,06:52:00,06:52:00,DW,2\n"
                      "n1,17:05:00,17:05:00,UN,1\nn1,17:30:00,17:30:00,DW,2\nn1,17:41:00,17:41:00,RU,3\n"
                      "short,08:00:00,08:00:00,DW,1\nshort,08:20:00,08:20:00,UN,2\n"
                      "lw,07:12:00,07:12:00,RU,1\nlw,07:22:00,07:22:00,DW,2\n"
                      "s3,09:12:00,09:12:00,RU,1\ns3,09:22:00,09:22:00,DW,2\n"
                      "late,24:10:00,24:10:00,DW,1\nlate,24:21:00,24:21:00,RU,2\n",
}


class BuildTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.NamedTemporaryFile(suffix=".zip", delete=False)
        with zipfile.ZipFile(self.tmp, "w") as z:
            for name, body in FILES.items():
                z.writestr(name, body)
        self.tmp.close()
        self.data = bt.build(self.tmp.name, dt.date(2026, 12, 13), 10)

    def tearDown(self):
        os.unlink(self.tmp.name)

    def test_days_and_schedules(self):
        d = self.data
        self.assertEqual(d["days"], {"2026-12-14": "S1", "2026-12-15": "S1", "2026-12-19": "S2"})
        self.assertEqual(d["firstDate"], "2026-12-14")
        self.assertEqual(d["lastDate"], "2026-12-19")

    def test_weekday_trains_sorted_and_filtered(self):
        s1 = self.data["schedules"]["S1"]
        self.assertEqual([(t["depart"], t["arrive"]) for t in s1["southbound"]], [("06:42", "06:52"), ("07:12", "07:23")])
        self.assertEqual([(t["depart"], t["arrive"]) for t in s1["northbound"]], [("17:30", "17:41"), ("24:10", "24:21")])
        self.assertEqual(s1["northbound"][0]["headsign"], "Aurora")

    def test_saturday(self):
        s2 = self.data["schedules"]["S2"]
        self.assertEqual([(t["depart"], t["arrive"]) for t in s2["southbound"]], [("09:12", "09:22")])
        self.assertEqual(s2["northbound"], [])

    def test_format_header(self):
        self.assertEqual(self.data["format"], "commute-timetable")
        self.assertEqual(self.data["version"], 1)
        self.assertIn("Metrolinx", self.data["attribution"])


if __name__ == "__main__":
    unittest.main()
