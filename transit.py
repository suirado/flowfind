import json
import math
import os
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import Semaphore

import tomtom
from clock import zone_name
from town import get_place_info
from traffic import metres_between

PLAN_URL = "https://api.transitous.org/api/v5/plan"
CONTACT = os.environ.get("TRANSIT_CONTACT", "")
AGENT = f"FlowFind/0.1 (local traffic map{'; ' + CONTACT if CONTACT else ''})"
KEEP = 300
LOCAL = "BUS,TRAM,SUBWAY,SUBURBAN,FERRY,FUNICULAR"
KINDS = {"WALK": "walk", "CAR": "taxi", "BUS": "bus", "COACH": "coach", "TRAM": "tram", "SUBWAY": "metro", "SUBURBAN": "train",
         "FERRY": "ferry", "FUNICULAR": "tram", "AERIAL_LIFT": "tram", "AIRPLANE": "fly"}
TITLES = {"train": "Train", "coach": "Coach", "bus": "Bus", "tram": "Tram", "metro": "Metro", "ferry": "Ferry", "fly": "Flight"}
TICKETS = [("CFR", "CFR tickets", "https://bilete.cfrcalatori.ro/ro-RO/Itineraries"),
           ("FlixBus", "FlixBus tickets", "https://www.flixbus.ro/")]
AIRPORTS = json.loads((Path(__file__).parent / "data" / "airports.json").read_text(encoding="utf-8"))
AT_AIRPORT, AFTER_LANDING = 120, 35
_answers = {}
_line = Semaphore(2)


def iso(moment):
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def moment(text):
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


def minutes_between(start, end):
    return round((moment(end) - moment(start)).total_seconds() / 60)


def km_apart(a, b):
    return metres_between(a, b) / 1000


def unpack_line(text, precision):
    points, at, lat, lon = [], 0, 0, 0
    while at < len(text):
        step = []
        for _ in range(2):
            value = shift = 0
            while True:
                bits = ord(text[at]) - 63
                at += 1
                value |= (bits & 31) << shift
                shift += 5
                if bits < 32:
                    break
            step.append(~(value >> 1) if value & 1 else value >> 1)
        lat, lon = lat + step[0], lon + step[1]
        points.append([round(lat / 10 ** precision, 5), round(lon / 10 ** precision, 5)])
    return simpler(points)


def simpler(points, tolerance=0.00007):
    if len(points) < 3:
        return points
    if km_apart(points[0], points[-1]) > 40:
        tolerance *= 5
    keep, spans = {0, len(points) - 1}, [(0, len(points) - 1)]
    while spans:
        first, last = spans.pop()
        (ay, ax), (by, bx) = points[first], points[last]
        dy, dx = by - ay, bx - ax
        length = dx * dx + dy * dy
        worst, at = tolerance ** 2, None
        for n in range(first + 1, last):
            y, x = points[n]
            t = max(0, min(1, ((x - ax) * dx + (y - ay) * dy) / length)) if length else 0
            off = (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2
            if off > worst:
                worst, at = off, n
        if at:
            keep.add(at)
            spans += [(first, at), (at, last)]
    return [points[n] for n in sorted(keep)]


def read_stop(stop, when):
    return {"name": {"START": "Start", "END": "Destination"}.get(stop["name"], stop["name"]), "time": when,
            "tz": stop.get("tz", ""), "point": [stop["lat"], stop["lon"]], "track": stop.get("track", "")}


def read_leg(leg):
    mode = leg["mode"]
    geometry = leg.get("legGeometry") or {}
    return {
        "kind": KINDS.get(mode, "train" if "RAIL" in mode or mode == "LONG_DISTANCE" else "bus"),
        "line": leg.get("displayName") or leg.get("routeShortName") or "", "operator": leg.get("agencyName") or "",
        "towards": leg.get("headsign") or "",
        "from": read_stop(leg["from"], leg["startTime"]), "to": read_stop(leg["to"], leg["endTime"]),
        "minutes": round(leg["duration"] / 60), "km": round(leg.get("distance", 0) / 1000, 1),
        "stops": len(leg.get("intermediateStops") or []) + 1,
        "live": bool(leg.get("realTime")),
        "late": minutes_between(leg["scheduledStartTime"], leg["startTime"]) if leg.get("realTime") else 0,
        "points": unpack_line(geometry.get("points", ""), geometry.get("precision", 6)),
    }


def ticket_price(found):
    transfers = found.get("fareTransfers") or []
    rides = {(leg.get("fareTransferIndex"), leg.get("effectiveFareLegIndex")) for leg in found["legs"] if leg["mode"] not in ("WALK", "BIKE", "CAR")}
    if not transfers or any(None in ride for ride in rides):
        return None

    def cheapest(options):
        found = [p for option in options for p in option
                 if p["amount"] > 0 and (p.get("riderCategory") or {"isDefaultFareCategory": True}).get("isDefaultFareCategory")]
        return min(found, key=lambda p: p["amount"], default=None)

    paid = []
    for transfer in transfers:
        tickets = [cheapest(options) for options in transfer.get("effectiveFareLegProducts", [])]
        if not tickets or None in tickets:
            return None
        rule, extra = transfer.get("rule"), transfer.get("transferProducts") or []
        if rule == "AB" and not extra:
            return None
        paid += {"A_AB": tickets[:1], "AB": []}.get(rule, tickets) + extra[:1]
    if len({p["currency"] for p in paid}) != 1:
        return None
    return {"amount": round(sum(p["amount"] for p in paid), 2), "currency": paid[0]["currency"]}


def read_journey(found):
    legs = [read_leg(leg) for leg in found["legs"]]
    rides = [leg for leg in legs if leg["kind"] not in ("walk", "taxi")]
    if not rides or any(leg.get("cancelled") for leg in found["legs"]):
        return None
    legs = [leg for leg in legs if leg["kind"] != "walk" or leg["minutes"] >= 1]
    return {"start": found["startTime"], "end": found["endTime"], "minutes": round(found["duration"] / 60),
            "changes": len(rides) - 1, "price": ticket_price(found), "legs": legs, "main": max(rides, key=lambda leg: leg["minutes"])}


def timetable(start, end, when, modes="", hours=0):
    params = {"fromPlace": f"{start[0]},{start[1]}", "toPlace": f"{end[0]},{end[1]}", "time": iso(when), "numItineraries": 6, "withFares": "true"}
    if modes:
        params["transitModes"] = modes
    if hours:
        params["searchWindow"] = hours * 3600
    if hours and modes:
        params["preTransitModes"] = params["postTransitModes"] = "WALK,CAR"
    request = urllib.request.Request(f"{PLAN_URL}?{urllib.parse.urlencode(params)}", headers={"User-Agent": AGENT})
    for wait in (2, 4, 0):
        try:
            with _line, urllib.request.urlopen(request, timeout=20) as response:
                return [j for j in map(read_journey, json.load(response).get("itineraries", [])) if j]
        except OSError as error:
            print("Transitous:", error)
            if not wait:
                raise
            time.sleep(wait)


def worth_taking(journeys):
    best = {}
    for j in journeys:
        key = (j["main"]["line"], j["main"]["from"]["time"])
        if key not in best or j["minutes"] + 8 * j["changes"] < best[key]["minutes"] + 8 * best[key]["changes"]:
            best[key] = j
    kept = [j for j in best.values() if not any(
        o is not j and o["start"] >= j["start"] and o["end"] <= j["end"] and (o["start"], o["end"]) != (j["start"], j["end"])
        for o in best.values())]
    return sorted(kept, key=lambda j: (j["end"], j["start"]))[:5]


def public_ways(journeys):
    ways = []
    for kind, title in TITLES.items():
        mine = worth_taking([j for j in journeys if j["main"]["kind"] == kind])
        if not mine:
            continue
        operators = " ".join(leg["operator"] for j in mine for leg in j["legs"])
        ways.append({"id": kind, "kind": kind, "title": title, "journeys": mine,
                     "links": [{"label": label, "url": url} for word, label, url in TICKETS if word in operators]})
    return ways


def own_way(kind, start, end, when):
    mode = {"drive": "car", "bike": "bicycle", "walk": "pedestrian"}[kind]
    trip = tomtom.trip(mode, start, end, when if when > datetime.now(timezone.utc) + timedelta(minutes=5) else None)
    minutes, arrive = max(1, round(trip["seconds"] / 60)), when + timedelta(seconds=trip["seconds"])
    leg = {"kind": kind, "line": "", "operator": "", "towards": "", "minutes": minutes, "km": round(trip["metres"] / 1000, 1),
           "stops": 0, "live": kind == "drive", "late": 0, "points": simpler(trip["points"]), "traffic_min": round(trip["delay"] / 60),
           "from": {"name": "Start", "time": iso(when), "tz": zone_name(start), "point": start, "track": ""},
           "to": {"name": "Destination", "time": iso(arrive), "tz": zone_name(end), "point": end, "track": ""}}
    return {"start": iso(when), "end": iso(arrive), "minutes": minutes, "changes": 0, "legs": [leg], "main": leg}


def airports_near(point, reach=170):
    near = [{**a, "km": km_apart(point, a["point"])} for a in AIRPORTS if abs(a["point"][0] - point[0]) < 2]
    return sorted((a for a in near if a["km"] <= reach), key=lambda a: a["km"] - 40 * a["big"])[:2]


def arc(a, b, steps=40):
    to_xyz = lambda p: (math.cos(p[0]) * math.cos(p[1]), math.cos(p[0]) * math.sin(p[1]), math.sin(p[0]))
    u, v = (to_xyz([math.radians(x) for x in p]) for p in (a, b))
    angle = math.acos(max(-1, min(1, sum(x * y for x, y in zip(u, v)))))
    points = []
    for n in range(steps + 1):
        p, q = math.sin((1 - n / steps) * angle) / math.sin(angle), math.sin(n / steps * angle) / math.sin(angle)
        x, y, z = (p * i + q * j for i, j in zip(u, v))
        points.append([round(math.degrees(math.atan2(z, math.hypot(x, y))), 4), round(math.degrees(math.atan2(y, x)), 4)])
    return points


def by_air(start, end, when, leaving, landing):
    km = km_apart(leaving["point"], landing["point"])
    air = round(km / 780 * 60 + 35)
    to, away = own_way("drive", start, leaving["point"], when), own_way("drive", landing["point"], end, when)
    first, last = to["legs"][0], away["legs"][0]
    stop = lambda a: {"name": f"{a['name']} ({a['code']})", "time": "", "tz": "", "point": a["point"], "track": ""}
    first["to"], last["from"] = stop(leaving), stop(landing)
    first["from"]["time"] = last["to"]["time"] = ""
    flight = {"kind": "fly", "line": f"{leaving['code']} to {landing['code']}", "operator": "", "towards": "", "minutes": air,
              "km": round(km), "stops": 0, "live": False, "late": 0, "points": arc(leaving["point"], landing["point"]),
              "from": stop(leaving), "to": stop(landing), "before": AT_AIRPORT, "after": AFTER_LANDING}
    query = f"Flights from {leaving['code']} to {landing['code']} on {when:%Y-%m-%d} one way"
    return {"id": f"fly-{leaving['code']}-{landing['code']}", "kind": "fly", "title": "Fly", "estimate": True,
            "journeys": [{"start": "", "end": "", "minutes": first["minutes"] + AT_AIRPORT + air + AFTER_LANDING + last["minutes"],
                          "changes": 0, "legs": [first, flight, last], "main": flight}],
            "links": [{"label": f"See flights {leaving['code']} to {landing['code']}",
                       "url": "https://www.google.com/travel/flights?" + urllib.parse.urlencode({"q": query})}]}


def attempt(what, *args):
    try:
        return what(*args)
    except Exception as exc:
        print(f"Transit: {what.__name__} {args[0] if isinstance(args[0], str) else ''} failed: {type(exc).__name__} {exc}", flush=True)
        return None


def also_check(start, end, when):
    romania = lambda p: 43.6 < p[0] < 48.3 and 20.2 < p[1] < 29.8
    if not (romania(start) and romania(end)):
        return []
    places = [attempt(get_place_info, *p) or {} for p in (start, end)]
    names = ["" if "error" in p else p.get("name", "") for p in places]
    links = [{"label": "Autogari", "note": "regional coaches and minibuses", "url": "https://www.autogari.ro/"}]
    if all(names):
        query = urllib.parse.urlencode({"fn": names[0], "tn": names[1], "db": f"{when:%Y-%m-%d}"})
        links.append({"label": "BlaBlaCar", "note": f"shared cars, {names[0]} to {names[1]}", "url": f"https://www.blablacar.ro/search?{query}"})
    return links


def ways(start, end, when):
    key = (*(round(x, 4) for x in (*start, *end)), int(when.timestamp()) // KEEP)
    if key in _answers:
        return _answers[key]
    far = km_apart(start, end)
    searches = [("", 0)] if far < 40 else [(f"RAIL,{LOCAL}", 16), (f"COACH,{LOCAL}", 16)]
    own = ["bike"] * (far < 25) + ["walk"] * (far < 6)
    pairs = []
    if far > 250:
        outs, ins = airports_near(start), airports_near(end)
        pairs = [(a, b) for a, b in [(o, ins[0]) for o in outs] + [(outs[0], i) for i in ins[1:]]
                 if km_apart(a["point"], b["point"]) > 180][:2] if outs and ins else []
    with ThreadPoolExecutor(8) as pool, ThreadPoolExecutor(2) as roads:
        timetables = [pool.submit(attempt, timetable, start, end, when, *search) for search in searches]
        others = pool.submit(also_check, start, end, when) if far > 40 else None
        alone = [(kind, roads.submit(attempt, own_way, kind, start, end, when)) for kind in own]
        flights = [roads.submit(attempt, by_air, start, end, when, a, b) for a, b in pairs]
        answers = [t.result() for t in timetables]
        if answers == [[]]:
            answers = [attempt(timetable, start, end, when, "", 12)]
        found = public_ways([j for answer in answers for j in answer or []])
        for kind, trip in alone:
            if trip.result():
                found.append({"id": kind, "kind": kind, "title": {"bike": "Cycle", "walk": "Walk"}[kind],
                              "journeys": [trip.result()], "links": []})
        found += [f.result() for f in flights if f.result()]
    for journey in (j for w in found for j in w["journeys"]):
        journey["main"] = {"line": journey["main"]["line"]}
    answer = {"ways": found, "leave": iso(when), "also": others.result() if others else [],
              "timetables": all(a is not None for a in answers)}
    if answer["timetables"]:
        if len(_answers) > 200:
            _answers.clear()
        _answers[key] = answer
    return answer
