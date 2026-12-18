import json
import time
import urllib.parse
from pathlib import Path

from clock import ask_open_meteo, remember

API_URL = "https://api.open-meteo.com/v1/forecast"
CACHE_SECONDS = 600
_cache = {}

CONDITIONS = json.loads((Path(__file__).parent / "data" / "weather-conditions.json").read_text(encoding="utf-8"))


ICON_SVG = json.loads((Path(__file__).parent / "data" / "weather-icons.json").read_text(encoding="utf-8"))


def describe(code):
    for low, high, text, icon, tip in CONDITIONS:
        if low <= code <= high:
            return text, icon, tip
    return "Unknown", "cloud", "Check local conditions before you set off."


def driving_tip(code, temperature, wind):
    tip = describe(code)[2]
    if temperature <= 1 and describe(code)[1] not in ("snow", "storm"):
        tip = "Near freezing: watch for ice on bridges and shaded roads."
    if wind >= 50:
        tip += " Strong wind: take care on open roads."
    return tip


def daylight(sunrise, sunset):
    start_h, start_m = map(int, sunrise.split(":"))
    end_h, end_m = map(int, sunset.split(":"))
    minutes = (end_h * 60 + end_m) - (start_h * 60 + start_m)
    if minutes <= 0:
        return "No daylight today"
    hours, rest = divmod(minutes, 60)
    return f"{hours} h {rest} min of daylight"


def details(feels_like, wind, humidity):
    parts = [f"Feels {feels_like}°", f"wind {wind} km/h"]
    if humidity >= 90:
        parts.append("very humid")
    return " · ".join(parts)


def to_minutes(hhmm):
    hours, minutes = map(int, hhmm.split(":"))
    return hours * 60 + minutes


def next_hours(hourly, now_iso, count=6):
    start = next((n for n, t in enumerate(hourly["time"]) if t[:13] >= now_iso[:13]), 0) + 1
    hours = []
    for n in range(start, min(start + count, len(hourly["time"]))):
        _, icon, _ = describe(hourly["weather_code"][n])
        if icon == "sun" and not hourly["is_day"][n]:
            icon = "moon"
        hours.append({"time": hourly["time"][n][-5:-3], "temp": round(hourly["temperature_2m"][n]),
                      "chance": hourly["precipitation_probability"][n] or 0, "icon_svg": ICON_SVG[icon]})
    return hours


def ice_risk(temperature, code, humidity, precipitation):
    icon = describe(code)[1]
    wet = precipitation > 0 or icon in ("rain", "snow", "fog") or humidity >= 90
    if temperature <= -3 and wet:
        return {"level": 3, "label": "High", "text": "Freezing and wet"}
    if temperature <= 1 and wet:
        return {"level": 2, "label": "Likely", "text": "Wet roads near 0°"}
    if temperature <= 3:
        return {"level": 1, "label": "Low", "text": "Bridges may be slippery"}
    return {"level": 0, "label": "None", "text": f"{round(temperature)}° and above freezing"}


def visibility(metres):
    if metres is None:
        return {"km": None, "label": "–", "text": "No reading"}
    km = metres / 1000
    if km >= 20:
        word = "Excellent"
    elif km >= 10:
        word = "Good"
    elif km >= 4:
        word = "Moderate"
    elif km >= 1:
        word = "Poor"
    else:
        word = "Very poor: fog"
    return {"km": round(km, 1) if km < 10 else round(km), "label": word,
            "text": "Headlights on" if km < 4 else "Clear view ahead"}


def sun_arc(sunrise, sunset, clock):
    rise, set_, now = to_minutes(sunrise), to_minutes(sunset), to_minutes(clock)
    if rise <= now < set_:
        left = set_ - now
        text = f"Sunset in {left // 60} h {left % 60} min" if left >= 60 else f"Sunset in {left} min"
        if left <= 60:
            text += " · glare on western roads"
        return {"progress": round((now - rise) / (set_ - rise), 3), "day": True, "text": text}
    until = (rise - now) % 1440
    return {"progress": 1 if now >= set_ else 0, "day": False,
            "text": f"Dark · sunrise in {until // 60} h {until % 60} min"}


def fetch_weather(lat, lon):
    params = {
        "latitude": lat, "longitude": lon, "timezone": "auto", "forecast_days": 2,
        "current": "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,"
                   "relative_humidity_2m,is_day,wind_gusts_10m,visibility,precipitation",
        "hourly": "temperature_2m,precipitation_probability,weather_code,is_day",
        "daily": "sunrise,sunset,temperature_2m_max,temperature_2m_min",
    }
    found = ask_open_meteo(f"{API_URL}?{urllib.parse.urlencode(params)}")
    remember(lat, lon, found)
    return found


def get_weather(lat, lon):
    key = (round(lat, 1), round(lon, 1))
    cached = _cache.get(key)
    if cached and time.time() - cached["at"] < CACHE_SECONDS:
        return cached["data"]

    raw = fetch_weather(*key)
    now, day = raw["current"], raw["daily"]
    text, icon, _ = describe(now["weather_code"])
    if icon == "sun" and not now["is_day"]:
        icon = "moon"
    data = {
        "temperature": round(now["temperature_2m"]),
        "feels_like": round(now["apparent_temperature"]),
        "high": round(day["temperature_2m_max"][0]),
        "low": round(day["temperature_2m_min"][0]),
        "wind_kmh": round(now["wind_speed_10m"]),
        "humidity": now["relative_humidity_2m"],
        "condition": text,
        "icon": icon,
        "icon_svg": ICON_SVG.get(icon, ICON_SVG["cloud"]),
        "tip": driving_tip(now["weather_code"], now["temperature_2m"], now["wind_speed_10m"]),
        "sunrise": day["sunrise"][0][-5:],
        "sunset": day["sunset"][0][-5:],
    }
    data["details"] = details(data["feels_like"], data["wind_kmh"], data["humidity"])
    data["daylight"] = daylight(data["sunrise"], data["sunset"])
    clock = now["time"][-5:]
    data["hours"] = next_hours(raw["hourly"], now["time"])
    data["ice"] = ice_risk(now["temperature_2m"], now["weather_code"], now["relative_humidity_2m"], now["precipitation"])
    data["visibility"] = visibility(now.get("visibility"))
    data["gusts_kmh"] = round(now.get("wind_gusts_10m") or 0)
    data["sun"] = sun_arc(data["sunrise"], data["sunset"], clock)
    _cache[key] = {"at": time.time(), "data": data}
    if len(_cache) > 100:
        _cache.pop(next(iter(_cache)))
    return data
