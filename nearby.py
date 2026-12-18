import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from clock import now_at
from config import CACHE_DIR
import tomtom
from explore import open_now, tomtom_hours
from traffic import metres_between

STOPS = [("fuel", "Fuel", 7311), ("charging", "EV charging", 7309),
         ("pharmacy", "Pharmacy", 7326), ("station", "Train station", 7380)]
NOT_A_PHARMACY = ("veterin", "naturist", "fito", "plafar")
FOLDER = CACHE_DIR / "nearby"
KEEP_PLACES = 30 * 86400
KEEP_TIMES = 300
_times = {}


def places(category, lat, lon):
    lat, lon = round(lat / 0.02) * 0.02, round(lon / 0.02) * 0.02
    saved = FOLDER / f"{category}_{lat:.2f}_{lon:.2f}.json"
    if saved.exists() and time.time() - saved.stat().st_mtime < KEEP_PLACES:
        return json.loads(saved.read_text(encoding="utf-8"))
    found = tomtom.search("nearbySearch/", {"lat": lat, "lon": lon, "radius": 25000, "limit": 20,
                                            "categorySet": category, "openingHours": "nextSevenDays"})
    result = [{"name": r["poi"]["name"], "point": [r["position"]["lat"], r["position"]["lon"]],
               "hours": tomtom_hours(r["poi"])} for r in found["results"]
              if category != 7326 or not any(word in r["poi"]["name"].lower() for word in NOT_A_PHARMACY)]
    FOLDER.mkdir(parents=True, exist_ok=True)
    saved.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    return result


def nearest(stop, lat, lon):
    kind, label, category = stop
    try:
        now = now_at(lat, lon)
        known = [{**p, "open": open_now(p["hours"], now)} for p in places(category, lat, lon)]
        place = min((p for p in known if p["open"] is not False), key=lambda p: metres_between((lat, lon), p["point"]))
        trip = tomtom.routes_between((lat, lon), place["point"])[0]["summary"]
    except Exception as exc:
        print(f"Nearest {kind} failed: {type(exc).__name__}", flush=True)
        return None
    return {"kind": kind, "label": label, "name": place["name"], "point": place["point"], "open": place["open"],
            "minutes": max(1, round(trip["travelTimeInSeconds"] / 60)), "km": round(trip["lengthInMeters"] / 1000, 1),
            "traffic_min": round(trip.get("trafficDelayInSeconds", 0) / 60)}


def around(lat, lon):
    key = (round(lat, 3), round(lon, 3))
    if key in _times and time.time() - _times[key]["at"] < KEEP_TIMES:
        return _times[key]["stops"]
    with ThreadPoolExecutor(2) as pool:
        stops = [s for s in pool.map(lambda stop: nearest(stop, lat, lon), STOPS) if s]
    if len(stops) == len(STOPS):
        _times[key] = {"at": time.time(), "stops": stops}
    return stops
