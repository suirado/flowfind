import json
import time
import urllib.request
from datetime import datetime, timedelta, timezone

URL = "https://api.open-meteo.com/v1/forecast?timezone=auto&latitude={}&longitude={}"
KEEP = 6 * 3600
_zones = {}


def ask_open_meteo(url):
    request = urllib.request.Request(url, headers={"User-Agent": "FlowFind/0.1 (local traffic map)"})
    for timeout in (1.2, 1.5, 4):
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return json.load(response)
        except (OSError, ValueError) as exc:
            problem = exc
    raise problem


def remember(lat, lon, found):
    key = (round(lat, 1), round(lon, 1))
    _zones[key] = {"at": time.time(), "name": found["timezone"], "offset": found["utc_offset_seconds"]}
    return _zones[key]


def zone(lat, lon):
    key = (round(lat, 1), round(lon, 1))
    known = _zones.get(key)
    if known and time.time() - known["at"] < KEEP:
        return known
    try:
        return remember(lat, lon, ask_open_meteo(URL.format(*key)))
    except (OSError, ValueError):
        return known


def zone_name(point):
    return (zone(*point) or {}).get("name", "")


def now_at(lat, lon):
    there = zone(lat, lon)
    if not there:
        return datetime.now()
    return (datetime.now(timezone.utc) + timedelta(seconds=there["offset"])).replace(tzinfo=None)
