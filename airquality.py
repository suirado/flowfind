import json
import time
import urllib.parse
import urllib.request

API_URL = "https://air-quality-api.open-meteo.com/v1/air-quality"
CACHE_SECONDS = 1800
_cache = {}

BANDS = [
    (20, "Good", "Fresh air: windows down"),
    (40, "Fair", "Fine for everyone"),
    (60, "Moderate", "Sensitive people take care"),
    (80, "Poor", "Recirculate the car's air"),
    (100, "Very poor", "Keep windows closed"),
    (10_000, "Extremely poor", "Avoid long exposure"),
]


def band(index):
    for limit, name, note in BANDS:
        if index <= limit:
            return name, note
    return BANDS[-1][1], BANDS[-1][2]


def get_air(lat, lon):
    key = (round(lat, 1), round(lon, 1))
    cached = _cache.get(key)
    if cached and time.time() - cached["at"] < CACHE_SECONDS:
        return cached["data"]
    params = {"latitude": key[0], "longitude": key[1], "timezone": "auto", "past_days": 1, "forecast_days": 1,
              "hourly": "european_aqi,pm2_5,nitrogen_dioxide"}
    with urllib.request.urlopen(f"{API_URL}?{urllib.parse.urlencode(params)}", timeout=8) as response:
        hourly = json.load(response)["hourly"]
    clock = time.strftime("%Y-%m-%dT%H:00")
    readings = [n for n, t in enumerate(hourly["time"])
                if (hourly["european_aqi"][n] or 0) > 0 and t <= clock]
    if not readings:
        raise ValueError("no air quality readings")
    n = readings[-1]
    now = {"european_aqi": hourly["european_aqi"][n], "pm2_5": hourly["pm2_5"][n],
           "nitrogen_dioxide": hourly["nitrogen_dioxide"][n]}
    measured_at = hourly["time"][n][-5:]
    index = round(now.get("european_aqi") or 0)
    name, note = band(index)
    data = {"index": index, "label": name, "text": note,
            "pm25": round(now.get("pm2_5") or 0, 1), "no2": round(now.get("nitrogen_dioxide") or 0),
            "gauge": min(100, index), "at": measured_at}
    _cache[key] = {"at": time.time(), "data": data}
    if len(_cache) > 100:
        _cache.pop(next(iter(_cache)))
    return data
