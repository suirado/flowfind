import json
import os
import threading
import time
import random
import urllib.error
import urllib.parse
import urllib.request
from collections import OrderedDict
from pathlib import Path

from config import CACHE_DIR, ON_VERCEL, CACHE_SECONDS, TOMTOM_API_KEY

BASE = "https://api.tomtom.com/traffic"
TIMEOUT = 8


def _get(url, params):
    params = {**params, "key": TOMTOM_API_KEY}
    full_url = f"{url}?{urllib.parse.urlencode(params)}"
    for pause in (0.4, 0.8, 1.4, None):
        try:
            with urllib.request.urlopen(full_url, timeout=TIMEOUT) as response:
                return response.read()
        except urllib.error.HTTPError as exc:
            if exc.code != 429 or not pause:
                raise
            time.sleep(pause + random.random() * 0.3)


def incidents_in(min_lat, min_lon, max_lat, max_lon):
    fields = (
        "{incidents{type,geometry{type,coordinates},"
        "properties{iconCategory,magnitudeOfDelay,events{description},from,to,delay,length}}}"
    )
    url = f"{BASE}/services/5/incidentDetails"
    params = {
        "bbox": f"{min_lon},{min_lat},{max_lon},{max_lat}",
        "fields": fields,
        "language": "en-GB",
        "timeValidityFilter": "present",
    }
    return json.loads(_get(url, params)).get("incidents", [])


_tiles = OrderedDict()
MAX_TILES = 2000


def flow_tile(z, x, y):
    key = (z, x, y)
    hit = _tiles.get(key)
    if hit and time.time() - hit[0] < CACHE_SECONDS:
        _tiles.move_to_end(key)
        return hit[1]
    tile = _fetch_flow_tile(z, x, y)
    _tiles[key] = (time.time(), tile)
    if len(_tiles) > MAX_TILES:
        _tiles.popitem(last=False)
    return tile


def _fetch_flow_tile(z, x, y):
    url = f"{BASE}/map/4/tile/flow/relative/{z}/{x}/{y}.pbf"
    return _get(url, {})


def routes_between(start, end, leave=None):
    url = f"https://api.tomtom.com/routing/1/calculateRoute/{start[0]},{start[1]}:{end[0]},{end[1]}/json"
    params = {
        "traffic": "true", "travelMode": "car", "routeType": "fastest",
        "maxAlternatives": 2, "computeTravelTimeFor": "all",
        "sectionType": "traffic", "instructionsType": "coded", "language": "en-GB",
    }
    if leave:
        params["departAt"] = leave.strftime("%Y-%m-%dT%H:%M:%SZ")
    return json.loads(_get(url, params)).get("routes", [])


def trip(mode, start, end, leave=None):
    url = f"https://api.tomtom.com/routing/1/calculateRoute/{start[0]},{start[1]}:{end[0]},{end[1]}/json"
    params = {"travelMode": mode, "routeType": "fastest", "traffic": "true"}
    if leave:
        params["departAt"] = leave.strftime("%Y-%m-%dT%H:%M:%SZ")
    for patience in (0.7, 1.5, None):
        try:
            route = json.loads(_get(url, params))["routes"][0]
            break
        except urllib.error.HTTPError as exc:
            if exc.code != 429 or not patience:
                raise
        time.sleep(patience)
    points = [[p["latitude"], p["longitude"]] for leg in route["legs"] for p in leg["points"]]
    summary = route["summary"]
    return {"seconds": summary["travelTimeInSeconds"], "metres": summary["lengthInMeters"],
            "delay": summary.get("trafficDelayInSeconds", 0), "points": points}


def minutes_ahead(points, wait):
    start, end = points[0], points[-1]
    params = {"key": TOMTOM_API_KEY, "traffic": "true", "travelMode": "car", "routeRepresentation": "summaryOnly",
              "departAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + wait * 60))}
    url = (f"https://api.tomtom.com/routing/1/calculateRoute/{start[0]},{start[1]}:{end[0]},{end[1]}/json?"
           + urllib.parse.urlencode(params))
    body = json.dumps({"supportingPoints": [{"latitude": lat, "longitude": lon} for lat, lon in points]}).encode()
    request = urllib.request.Request(url, body, {"Content-Type": "application/json"})
    for patience in (0.7, 1.5, None):
        try:
            with urllib.request.urlopen(request, timeout=12) as response:
                return json.load(response)["routes"][0]["summary"]["travelTimeInSeconds"] / 60
        except urllib.error.HTTPError as exc:
            if exc.code != 429 or not patience:
                raise
        time.sleep(patience)


SEARCH_URL = "https://api.tomtom.com/search/2/"
SEARCH_MONTHLY = int(os.environ.get("TOMTOM_SEARCH_MONTHLY", "300" if ON_VERCEL else "2400"))
_USAGE_FILE = CACHE_DIR / "tomtom-search-usage.json"
_usage_lock = threading.Lock()


class SearchBudgetSpent(Exception):
    pass


def search_left():
    month = time.strftime("%Y-%m")
    try:
        usage = json.loads(_USAGE_FILE.read_text())
    except (OSError, ValueError):
        usage = {}
    return SEARCH_MONTHLY - (usage.get("count", 0) if usage.get("month") == month else 0)


def _count_search():
    with _usage_lock:
        month = time.strftime("%Y-%m")
        try:
            usage = json.loads(_USAGE_FILE.read_text())
        except (OSError, ValueError):
            usage = {}
        if usage.get("month") != month:
            usage = {"month": month, "count": 0}
        if usage["count"] >= SEARCH_MONTHLY:
            raise SearchBudgetSpent
        usage["count"] += 1
        _USAGE_FILE.parent.mkdir(parents=True, exist_ok=True)
        _USAGE_FILE.write_text(json.dumps(usage))


def search(path, params):
    if not TOMTOM_API_KEY:
        raise SearchBudgetSpent
    _count_search()
    return json.loads(_get(f"{SEARCH_URL}{path}.json", params))
