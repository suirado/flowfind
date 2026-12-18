import math
import random
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

import flowstats
import insights
from clock import now_at
import tomtom
from config import CACHE_SECONDS, ROADS, TOMTOM_API_KEY, TOWN

INCIDENT_TYPES = {
    1: "Accident", 2: "Fog", 3: "Dangerous conditions", 4: "Rain", 5: "Ice",
    6: "Traffic jam", 7: "Lane closed", 8: "Road closed", 9: "Roadworks",
    10: "Wind", 11: "Flooding", 14: "Broken-down vehicle",
}
SEVERITY = {1: "minor", 2: "moderate", 3: "major", 4: "closure"}
SEVERITY_ORDER = ["closure", "major", "moderate", "minor", "unknown"]

INCIDENT_KIND = {
    1: "accident", 14: "accident",
    6: "jam",
    7: "closure", 8: "closure",
    9: "roadworks",
    2: "weather", 4: "weather", 5: "weather", 10: "weather", 11: "weather",
    3: "hazard",
}

INCIDENT_ICON = {
    1: "accident", 2: "fog", 3: "hazard", 4: "rain", 5: "ice", 6: "jam",
    7: "lane", 8: "closure", 9: "roadworks", 10: "wind", 11: "flood", 14: "breakdown",
}
BIG_ICONS = {"accident", "closure", "flood"}

JAM_LEVELS = {
    "minor": ("Slow traffic", "slow"),
    "moderate": ("Queuing traffic", "queue"),
    "major": ("Stationary traffic", "standstill"),
}

CLEAR_KMH = 50
SPEED_IN = {"minor": 28, "moderate": 14, "major": 6, "unknown": 20}
MAX_ESTIMATE_MIN = 45


def estimate_delay(severity, length_m):
    if not length_m or severity == "closure":
        return 0
    km = length_m / 1000
    lost = km / SPEED_IN.get(severity, 20) * 60 - km / CLEAR_KMH * 60
    return min(MAX_ESTIMATE_MIN, max(1, round(lost)))


CAR_SPACING_M = 7.5
CARS_PER_MIN = 20
QUEUE_SHARE = {"major": 1.0, "moderate": 0.6, "minor": 0.3, "unknown": 0.6}


def queue_wait(severity, length_m):
    if not length_m:
        return 1
    cars = length_m / CAR_SPACING_M
    return min(MAX_ESTIMATE_MIN, max(1, round(cars / CARS_PER_MIN * QUEUE_SHARE.get(severity, 0.6))))


def wait_minutes(kind, severity, length_m, reported_s):
    reported = round((reported_s or 0) / 60)
    if kind == "jam":
        plausible = queue_wait(severity, length_m)
        if reported and reported <= plausible:
            return reported, False
        return plausible, True
    if reported:
        return reported, False
    estimate = estimate_delay(severity, length_m)
    return estimate, estimate > 0


_cache = {}
_failure = {"at": 0, "error": None}
MAX_CACHED_AREAS = 50
MAX_INCIDENTS = 250
RETRY_AFTER_ERROR = 60


def congestion_level(ratio):
    if ratio > 0.75:
        return "free"
    if ratio > 0.5:
        return "moderate"
    if ratio > 0.25:
        return "heavy"
    return "jammed"


def to_map_points(road, lat, lon):
    return [[lat + dlat, lon + dlon] for dlat, dlon in road["points"]]


def live_incidents(lat, lon):
    pad = 0.06
    raw = tomtom.incidents_in(lat - pad, lon - pad, lat + pad, lon + pad)

    incidents = []
    for item in raw:
        props = item["properties"]
        coords = item["geometry"]["coordinates"]
        line = coords if item["geometry"]["type"] == "LineString" else [coords]
        line = [[lat_, lon_] for lon_, lat_ in line]
        events = props.get("events") or [{}]
        category = props.get("iconCategory")
        kind = INCIDENT_KIND.get(category, "hazard")
        severity = SEVERITY.get(props.get("magnitudeOfDelay"), "unknown")
        name, group = INCIDENT_TYPES.get(category, "Incident"), kind
        if kind == "jam" and severity in JAM_LEVELS:
            name, group = JAM_LEVELS[severity]
        delay, estimated = wait_minutes(kind, severity, props.get("length"), props.get("delay"))
        incidents.append({
            "type": name,
            "kind": kind,
            "icon": INCIDENT_ICON.get(category, "hazard"),
            "big": INCIDENT_ICON.get(category) in BIG_ICONS,
            "group": group,
            "severity": severity,
            "description": events[0].get("description", ""),
            "where": " → ".join(p for p in (props.get("from"), props.get("to")) if p),
            "delay_min": delay,
            "delay_estimated": estimated and delay > 0,
            "length_m": round(props.get("length") or 0),
            "point": line[0],
            "line": line,
        })
    incidents = merge_duplicates(incidents)
    incidents.sort(key=lambda i: (SEVERITY_ORDER.index(i["severity"]), -i["delay_min"]))
    return incidents[:MAX_INCIDENTS]


MERGE_WITHIN_METRES = 40


def metres_between(a, b):
    dlat = (a[0] - b[0]) * 111_320
    dlon = (a[1] - b[1]) * 111_320 * math.cos(math.radians(a[0]))
    return math.hypot(dlat, dlon)


JOIN_KINDS = {"closure", "roadworks"}
TOUCH_METRES = 40


def lines_touch(a, b):
    ends = [a[0], a[-1], b[0], b[-1]]
    return any(metres_between(end, point) <= TOUCH_METRES
               for end in ends[:2] for point in b) or any(
               metres_between(end, point) <= TOUCH_METRES for end in ends[2:] for point in a)


def merge_duplicates(incidents):
    merged = []
    for incident in incidents:
        twin = next((m for m in merged if m["kind"] == incident["kind"]
                     and (metres_between(m["point"], incident["point"]) <= MERGE_WITHIN_METRES
                          or (incident["kind"] in JOIN_KINDS and lines_touch(m["line"], incident["line"])))), None)
        if twin is None:
            merged.append(dict(incident, reports=1))
            continue
        twin["reports"] += 1
        twin["delay_min"] = max(twin["delay_min"], incident["delay_min"])
        twin["delay_estimated"] = twin.get("delay_estimated", False) or incident.get("delay_estimated", False)
        if SEVERITY_ORDER.index(incident["severity"]) < SEVERITY_ORDER.index(twin["severity"]):
            twin["severity"] = incident["severity"]
            twin["type"] = incident["type"]
            twin["group"] = incident.get("group", twin.get("group"))
        if incident["kind"] in JOIN_KINDS and lines_touch(twin["line"], incident["line"]):
            twin["line"] = twin["line"] + incident["line"]
            twin["length_m"] = twin.get("length_m", 0) + incident.get("length_m", 0)
        elif len(incident["line"]) > len(twin["line"]):
            twin["line"] = incident["line"]
        if incident["description"] and incident["description"] not in twin["description"]:
            twin["description"] = "; ".join(filter(None, [twin["description"], incident["description"]]))
        if incident["where"] and incident["where"] not in twin["where"]:
            if incident["kind"] in JOIN_KINDS:
                start, end = twin["where"].split(" → ")[0], incident["where"].split(" → ")[-1]
                twin["where"] = f"{start} → {end}" if start != end else start
            else:
                twin["where"] = f"{twin['where']} (both directions)" if twin["where"] else incident["where"]
    return merged


def rush_hour_factor(hour):
    if 7 <= hour <= 9 or 16 <= hour <= 18:
        return 0.9
    if 10 <= hour <= 15:
        return 0.55
    if 19 <= hour <= 22:
        return 0.4
    return 0.1


def demo_road(road, busy, lat, lon):
    load = min(1.0, max(0.0, busy + random.uniform(-0.25, 0.25)))
    speed = round(road["limit_kmh"] * (1 - load * 0.85))
    ratio = speed / road["limit_kmh"]
    return {
        "name": road["name"],
        "limit_kmh": road["limit_kmh"],
        "speed_kmh": speed,
        "level": congestion_level(ratio),
        "delay_min": round((1 - ratio) * 6, 1),
        "points": to_map_points(road, lat, lon),
    }


LEVEL_LABELS = {
    "free": "Light traffic",
    "moderate": "Moderate traffic",
    "heavy": "Heavy traffic",
    "jammed": "Gridlocked",
}

KIND_NAMES = {
    "accident": ("accident", "accidents"),
    "jam": ("jam", "jams"),
    "slow": ("slow stretch", "slow stretches"),
    "queue": ("queue", "queues"),
    "standstill": ("standstill", "standstills"),
    "closure": ("closure", "closures"),
    "roadworks": ("roadworks", "roadworks"),
    "weather": ("weather warning", "weather warnings"),
    "hazard": ("hazard", "hazards"),
}


def plural(count, one, many):
    return f"{count} {one if count == 1 else many}"


def delay_sentence(incidents):
    waits = sorted(i["delay_min"] for i in incidents if i["delay_min"] > 0)
    if not waits:
        return "No hold-ups reported in this area."
    worst = max(incidents, key=lambda i: i["delay_min"])
    road = worst["where"].split(" → ")[0] if worst["where"] else "one road"
    approx = "about " if worst.get("delay_estimated") else ""
    if len(waits) == 1:
        return f"One hold-up: {approx}{waits[0]} min on {road}."
    typical = waits[len(waits) // 2]
    return f"Longest wait {approx}{waits[-1]} min on {road}. Most hold-ups cost about {typical} min."


def incident_breakdown(incidents):
    groups, icons = {}, {}
    for incident in incidents:
        group = incident.get("group", incident["kind"])
        groups[group] = groups.get(group, 0) + 1
        icons[group] = incident.get("icon", incident["kind"])
    ordered = sorted(groups.items(), key=lambda kv: -kv[1])
    return [{"kind": icons[group], "count": count, "level": group,
             "name": plural(count, *KIND_NAMES.get(group, ("issue", "issues")))}
            for group, count in ordered]


def congestion_index(km):
    total = sum(km.values()) or 1
    return (km["moderate"] * 0.3 + km["heavy"] * 0.7 + km["jammed"]) / total


def overall_level(index):
    if index < 0.08:
        return "free"
    if index < 0.18:
        return "moderate"
    if index < 0.3:
        return "heavy"
    return "jammed"


RING_ORDER = (("jammed", "Jammed"), ("heavy", "Heavy"), ("moderate", "Slow"), ("free", "Clear"))


def ring_segments(km):
    total = sum(km.values()) or 1
    segments, start = [], 0.0
    for level, name in RING_ORDER:
        share = km[level] / total * 100
        segments.append({"level": level, "name": name, "km": round(km[level]),
                         "share": round(share), "start": round(start, 2), "end": round(start + share, 2)})
        start += share
    return segments


def summarize(km, incidents, source, now, error=None, roads=()):
    total = sum(km.values()) or 1
    slowed = total - km["free"]
    overall = overall_level(congestion_index(km))
    return {
        "source": source,
        "error": error,
        "updated": now.strftime("%H:%M:%S"),
        "roads": list(roads),
        "incidents": incidents,
        "summary": {
            "overall": overall,
            "label": LEVEL_LABELS[overall],
            "km": {level: round(value, 1) for level, value in km.items()},
            "total_km": round(total),
            "slowed_percent": round(slowed / total * 100),
            "ring": ring_segments(km),
            "incident_kinds": incident_breakdown(incidents),
            "incident_text": "incident around you" if len(incidents) == 1 else "incidents around you",
            "delay_text": delay_sentence(incidents),
        },
    }


def get_traffic(lat=None, lon=None):
    if lat is None or lon is None:
        lat, lon = TOWN["latitude"], TOWN["longitude"]
    now = now_at(lat, lon)
    error = None
    area = (round(lat, 2), round(lon, 2))

    if TOMTOM_API_KEY and time.time() - _failure["at"] < RETRY_AFTER_ERROR:
        error = _failure["error"]
    elif TOMTOM_API_KEY:
        cached = _cache.get(area)
        if cached and time.time() - cached["time"] < CACHE_SECONDS:
            return cached["data"]
        try:
            with ThreadPoolExecutor(max_workers=2) as pool:
                incidents = pool.submit(live_incidents, lat, lon)
                flow = flowstats.area_flow(lat, lon)
                km = flow["km"] if flow else {"free": 1, "moderate": 0, "heavy": 0, "jammed": 0}
                data = summarize(km, incidents.result(), "tomtom", now)
            data["insights"] = insights.build(area, km, data["incidents"],
                                              now, flow["flow_percent"] if flow else None)
            if len(_cache) >= MAX_CACHED_AREAS:
                _cache.pop(min(_cache, key=lambda k: _cache[k]["time"]))
            _cache[area] = {"time": time.time(), "data": data}
            return data
        except Exception as exc:
            error = f"Live traffic is unavailable ({exc}). Showing demo data."
            _failure.update(at=time.time(), error=error)

    busy = rush_hour_factor(now.hour)
    roads = [demo_road(road, busy, lat, lon) for road in ROADS]
    km = {"free": 0.0, "moderate": 0.0, "heavy": 0.0, "jammed": 0.0}
    for road in roads:
        km[road["level"]] += 1.0
    data = summarize(km, [], "demo", now, error, roads)
    data["insights"] = insights.build(area, km, [], now)
    return data
