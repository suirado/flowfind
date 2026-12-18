import json
import math
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, wait
from datetime import datetime, timedelta, timezone

import tomtom
import traffic
from clock import now_at, zone_name
from weather import get_weather

CACHE_SECONDS = 120
_cache = {}
_forecasts = {}

ISSUE_KIND = {"JAM": "jam", "ROAD_WORK": "roadworks", "ROAD_CLOSURE": "closure", "OTHER": "hazard"}
ISSUE_NAME = {"jam": "Queue", "roadworks": "Roadworks", "closure": "Road closed", "hazard": "Incident"}
SEVERITY = {0: "unknown", 1: "minor", 2: "moderate", 3: "major", 4: "closure"}
RISK_MIN = {"closure": 6, "hazard": 3, "roadworks": 1, "jam": 0}
WEATHER_SLOWDOWN = {"snow": 1.25, "rain": 1.08, "fog": 1.1, "storm": 1.15}


def weather_factor(weather):
    if not weather:
        return 1.0, None
    factor = WEATHER_SLOWDOWN.get(weather.get("icon"), 1.0)
    if weather.get("ice", {}).get("level", 0) >= 2:
        factor = max(factor, 1.2)
        return factor, "Icy roads likely: times include about 20% extra."
    if factor > 1:
        return factor, f"{weather['condition']}: times include about {round((factor - 1) * 100)}% extra."
    return factor, None


def via(route):
    instructions = route.get("guidance", {}).get("instructions", [])
    best, best_m = None, 0
    for here, there in zip(instructions, instructions[1:]):
        street = here.get("street") or " ".join(here.get("roadNumbers", []))
        metres = there.get("routeOffsetInMeters", 0) - here.get("routeOffsetInMeters", 0)
        if street and metres > best_m:
            best, best_m = street, metres
    return best


def _metres_to(points, index):
    return sum(traffic.metres_between(a, b) for a, b in zip(points[:index], points[1:index + 1]))


def issues(route, points):
    found = []
    for section in route.get("sections", []):
        if section.get("sectionType") != "TRAFFIC":
            continue
        kind = ISSUE_KIND.get(section.get("simpleCategory"), "hazard")
        start = section.get("startPointIndex", 0)
        cause = (section.get("tec", {}).get("causes") or [{}])[0]
        found.append({
            "kind": kind,
            "name": ISSUE_NAME[kind],
            "severity": SEVERITY.get(section.get("magnitudeOfDelay"), "unknown"),
            "delay_min": round(section.get("delayInSeconds", 0) / 60),
            "speed_kmh": section.get("effectiveSpeedInKmh"),
            "icon": kind,
            "where": "",
            "point": points[min(start, len(points) - 1)],
            "at_km": round(section.get("startPointIndex", 0) and _metres_to(points, start) / 1000, 1),
            "cause": cause.get("mainCauseCode"),
            "start": start,
        })
    return found


def describe(route, n, factor):
    summary = route["summary"]
    points = [[p["latitude"], p["longitude"]] for leg in route["legs"] for p in leg["points"]]
    found = issues(route, points)
    minutes = summary["travelTimeInSeconds"] / 60
    usual = (summary.get("historicTrafficTravelTimeInSeconds") or summary["travelTimeInSeconds"]) / 60
    risk = sum(RISK_MIN[i["kind"]] for i in found)
    return {
        "n": n,
        "points": points,
        "minutes": round(minutes * factor),
        "km": round(summary["lengthInMeters"] / 1000, 1),
        "traffic_min": round(summary.get("trafficDelayInSeconds", 0) / 60),
        "vs_usual": round(minutes - usual),
        "via": via(route),
        "issues": found,
        "score": minutes * factor + risk,
    }


def label(plans):
    best = min(plans, key=lambda p: p["score"])
    fastest = min(plans, key=lambda p: p["minutes"])
    shortest = min(plans, key=lambda p: p["km"])
    calmest = min(plans, key=lambda p: (len(p["issues"]), p["traffic_min"]))
    for plan in plans:
        tags = []
        if plan is best:
            tags.append("Recommended")
        if plan is fastest and plan is not best:
            tags.append("Fastest")
        if plan is shortest and len(plans) > 1:
            tags.append("Shortest")
        if plan is calmest and plan is not best and len(plans) > 1:
            tags.append("Fewest hold-ups")
        plan["tags"] = tags
        del plan["score"]
    plans.sort(key=lambda p: "Recommended" not in p["tags"])
    return plans


OSRM_URL = "https://router.project-osrm.org/route/v1/driving/"
USER_AGENT = "FlowFind/0.1 (local traffic map)"
NEAR_ROUTE_M = 35
CELL_DEG = 0.0005


def osrm_routes(start, end, via_point=None):
    stops = [start, via_point, end] if via_point else [start, end]
    url = (OSRM_URL + ";".join(f"{lon},{lat}" for lat, lon in stops) + "?"
           + urllib.parse.urlencode({"alternatives": "false" if via_point else 2, "overview": "full",
                                     "geometries": "geojson", "steps": "true"}))
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.loads(response.read()).get("routes", [])


def osrm_with_options(start, end):
    found = osrm_routes(start, end)
    if not found or len(found) >= 3:
        return found
    mid = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]
    dlat, dlon = end[0] - start[0], end[1] - start[1]
    for side in (0.22, -0.22):
        if len(found) >= 3:
            break
        via_point = [mid[0] - dlon * side, mid[1] + dlat * side]
        try:
            detour = osrm_routes(start, end, via_point)[:1]
        except Exception:
            continue
        if detour and detour[0]["distance"] <= found[0]["distance"] * 1.45 and all(
                overlap(detour[0], other) < 0.7 for other in found):
            found.append(detour[0])
    return found


def overlap(a, b):
    cells = {cell([lat, lon]) for lon, lat in b["geometry"]["coordinates"]}
    points = a["geometry"]["coordinates"]
    return sum(cell([lat, lon]) in cells for lon, lat in points) / max(1, len(points))


def cell(point):
    return (math.floor(point[0] / CELL_DEG), math.floor(point[1] / CELL_DEG))


def on_route(incidents, points):
    grid, along, metres = {}, [], 0
    for n, point in enumerate(points):
        if n:
            metres += traffic.metres_between(points[n - 1], point)
        along.append(metres)
        grid.setdefault(cell(point), []).append(n)
    def nearest(spot):
        r, c = cell(spot)
        hits = [n for i in (-1, 0, 1) for j in (-1, 0, 1) for n in grid.get((r + i, c + j), ())
                if traffic.metres_between(spot, points[n]) <= NEAR_ROUTE_M]
        return min(hits) if hits else None

    found = []
    for incident in incidents:
        line = incident["line"]
        spots = line[::max(1, len(line) // 12)] if len(line) > 1 else [incident["point"]]
        hits = [n for n in map(nearest, spots) if n is not None]
        if hits and len(hits) >= max(1, 0.6 * len(spots)):
            found.append((along[min(hits)], incident))
    found.sort(key=lambda pair: pair[0])
    return [{
        "kind": i["kind"] if i["kind"] in RISK_MIN else "hazard",
        "icon": i.get("icon", i["kind"]),
        "name": i["type"],
        "where": i["where"],
        "severity": i["severity"],
        "delay_min": i["delay_min"],
        "point": i["point"],
        "at_km": round(m / 1000, 1),
    } for m, i in found]


def describe_osrm(route, n, factor, incidents, speed_index):
    points = [[lat, lon] for lon, lat in route["geometry"]["coordinates"]]
    found = on_route(incidents, points)
    free = route["duration"] / 60
    slowed = free * (1 + (1 - min(speed_index, 100) / 100) * 0.5)
    held = sum(i["delay_min"] for i in found)
    minutes = (slowed + held) * factor
    risk = sum(RISK_MIN[i["kind"]] for i in found) + 10 * sum(i["kind"] == "closure" for i in found)
    streets = {}
    for step in (step for leg in route["legs"] for step in leg["steps"]):
        if step.get("name"):
            streets[step["name"]] = streets.get(step["name"], 0) + step["distance"]
    return {
        "n": n, "points": points, "minutes": round(minutes), "km": round(route["distance"] / 1000, 1),
        "traffic_min": round(slowed + held - free), "vs_usual": None,
        "via": max(streets, key=streets.get) if streets else None,
        "issues": found, "score": minutes + risk,
    }


def nearby_traffic(start, end):
    areas = [traffic.get_traffic(*start)]
    if traffic.metres_between(start, end) > 5000:
        areas.append(traffic.get_traffic(*end))
    incidents, seen = [], set()
    for area in areas:
        for incident in area["incidents"]:
            key = tuple(round(v, 4) for v in incident["point"])
            if key not in seen:
                seen.add(key)
                incidents.append(incident)
    speeds = [a["insights"]["speed"]["index"] for a in areas if a.get("insights")]
    return incidents, (sum(speeds) / len(speeds) if speeds else 100)


LEAVE_IN = (0, 15, 30, 45, 60, 90)


def breakdown(plan, factor):
    weather = plan["minutes"] - round(plan["minutes"] / factor)
    traffic_min = max(0, min(plan["traffic_min"], plan["minutes"] - weather))
    return {"drive": max(1, plan["minutes"] - traffic_min - weather), "traffic": traffic_min, "weather": weather}


def leave_times(start, end, n, leave=None):
    key = route_key(start, end, leave)
    data = _cache[key]["data"] if key in _cache else plan_routes(start, end, leave)
    first = max(0, (leave - datetime.now(timezone.utc)).total_seconds() / 60) if leave else 0
    plan = data["routes"][n]
    if data["source"] != "tomtom":
        return []
    made = _forecasts.get((key, n))
    if made and time.time() - made["at"] < 300:
        return made["times"]
    with ThreadPoolExecutor(3) as pool:
        ahead = list(pool.map(lambda wait: tomtom.minutes_ahead(plan["points"], first + wait), LEAVE_IN[1:]))
    times = [{"in_min": 0, "minutes": plan["minutes"]}]
    times += [{"in_min": wait, "minutes": round(m * data["factor"])} for wait, m in zip(LEAVE_IN[1:], ahead)]
    best = min(times, key=lambda t: (t["minutes"], t["in_min"]))
    for t in times:
        t["best"] = t is best
    _forecasts[(key, n)] = {"at": time.time(), "times": times}
    if len(_forecasts) > 100:
        _forecasts.pop(next(iter(_forecasts)))
    return times


def route_key(start, end, leave=None):
    return (*(round(v, 4) for v in (*start, *end)), leave and leave.isoformat())


def conditions(place):
    try:
        w = get_weather(*place)
    except Exception:
        return None
    return {"temperature": w["temperature"], "condition": w["condition"], "icon_svg": w["icon_svg"],
            "ice": w["ice"]["label"], "sunset": w["sunset"], "sun": w["sun"]}


_extras = ThreadPoolExecutor(10)


def plan_routes(start, end, leave=None):
    key = route_key(start, end, leave)
    cached = _cache.get(key)
    if cached and time.time() - cached["at"] < CACHE_SECONDS:
        return cached["data"]
    far_off = leave and leave - datetime.now(timezone.utc) > timedelta(hours=2)
    def about(place):
        return None if far_off else conditions(place), zone_name(place)

    asked = _extras.submit(tomtom.routes_between, start, end, leave)
    extras = [_extras.submit(about, start), _extras.submit(about, end)]
    done, _ = wait(extras, timeout=3)
    here, there = [e.result() if e in done else (None, "") for e in extras]
    weather = get_weather(*start) if here[0] else None
    factor, weather_note = weather_factor(weather)
    try:
        found = asked.result()
        plans = [describe(route, n, factor) for n, route in enumerate(found)]
        source = "tomtom"
    except urllib.error.HTTPError as exc:
        if exc.code not in (401, 403):
            raise
        found = osrm_with_options(start, end)
        incidents, speed = nearby_traffic(start, end)
        plans = [describe_osrm(route, n, factor, incidents, speed) for n, route in enumerate(found)]
        source = "osm"
    if not plans:
        raise ValueError("No driving route was found between these places.")
    quickest = min(p["minutes"] for p in plans)
    plans = label([p for p in plans if p["minutes"] <= quickest * 1.6])
    for plan in plans:
        plan["breakdown"] = breakdown(plan, factor)
    data = {
        "source": source,
        "factor": factor,
        "routes": plans,
        "weather": {} if far_off else {"start": here[0], "end": there[0]},
        "zones": [here[1], there[1]],
        "advice": [weather_note] if weather_note else [],
    }
    _cache[key] = {"at": time.time(), "data": data}
    if len(_cache) > 50:
        _cache.pop(next(iter(_cache)))
    return data


ACROSS_M = 2500
KEEP_AHEAD = 900
_ahead = {}


def area_ahead(lat, lon):
    key = (round(lat, 2), round(lon, 2))
    known = _ahead.get(key)
    if known and time.time() - known["at"] < KEEP_AHEAD:
        return known["data"]
    up, across = ACROSS_M / 111320, ACROSS_M / 111320 / max(0.2, math.cos(math.radians(lat)))
    start, end = [lat - up, lon - across], [lat + up, lon + across]
    now = datetime.now(timezone.utc)
    with ThreadPoolExecutor(2) as pool:
        trips = list(pool.map(lambda wait: tomtom.trip("car", start, end, now + timedelta(minutes=wait) if wait else None), LEAVE_IN))
    there = now_at(lat, lon)
    times = [{"at": "Now" if not wait else f"{there + timedelta(minutes=wait):%H:%M}", "minutes": round(trip["seconds"] / 60, 1)}
             for wait, trip in zip(LEAVE_IN, trips)]
    low, high = min(times, key=lambda t: t["minutes"]), max(times, key=lambda t: t["minutes"])
    first = times[0]["minutes"]
    if high["minutes"] - first >= max(1, first * 0.08):
        text = f"Getting slower, worst around {high['at']}"
    elif first - low["minutes"] >= max(1, first * 0.08):
        text = f"Easing, best around {low['at']}"
    else:
        text = "No big change expected"
    data = {"times": times, "text": text, "km": round(trips[0]["metres"] / 1000, 1)}
    _ahead[key] = {"at": time.time(), "data": data}
    if len(_ahead) > 100:
        _ahead.pop(next(iter(_ahead)))
    return data
