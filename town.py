import json
import urllib.parse
import urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo

from config import TOWN

HEADERS = {"User-Agent": "TownTraffic/0.1 (local demo app)"}
TIMEOUT = 8
_places = {}


def get_town_info():
    try:
        local_time = datetime.now(ZoneInfo(TOWN["timezone"]))
    except Exception:
        local_time = datetime.now()

    density = TOWN["population"] / TOWN["area_km2"]
    age = local_time.year - TOWN["founded"]

    return {
        "name": TOWN["name"],
        "country": TOWN["country"],
        "description": TOWN["description"],
        "facts": [
            ("Population", f"{TOWN['population']:,}"),
            ("Area", f"{TOWN['area_km2']} km²"),
            ("Density", f"{density:,.0f} people/km²"),
            ("Elevation", f"{TOWN['elevation_m']} m"),
            ("Founded", f"{TOWN['founded']} ({age} years ago)"),
            ("Local time", local_time.strftime("%H:%M, %A")),
        ],
        "center": [TOWN["latitude"], TOWN["longitude"]],
    }


def _get_json(url):
    request = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
        return json.loads(response.read())


def _lookup_town(lat, lon):
    params = urllib.parse.urlencode({
        "lat": lat, "lon": lon, "zoom": 10, "format": "jsonv2",
        "extratags": 1, "accept-language": "en",
    })
    return _get_json(f"https://nominatim.openstreetmap.org/reverse?{params}")


def _lookup_town_photon(lat, lon):
    for layer in ("city", "district"):
        params = urllib.parse.urlencode({"lat": lat, "lon": lon, "layer": layer, "lang": "en", "limit": 5})
        for feature in _get_json(f"https://photon.komoot.io/reverse?{params}").get("features", []):
            town = feature["properties"]
            if town.get("osm_key") != "place" or "metropolitan" in town["name"].lower():
                continue
            return {"name": town.get("city") or town["name"], "address": {"county": town.get("county"), "country": town.get("country")}}
    return {}


def _wikipedia_summary(name, wiki_tag):
    candidates = [("en", name)]
    if wiki_tag and ":" in wiki_tag:
        lang, title = wiki_tag.split(":", 1)
        candidates.append((lang, title))
    for lang, title in candidates:
        url = f"https://{lang}.wikipedia.org/api/rest_v1/page/summary/{urllib.parse.quote(title)}"
        try:
            page = _get_json(url)
        except Exception:
            continue
        if page.get("type") == "standard" and page.get("extract"):
            return {"text": shorten(page["extract"], 420),
                    "url": page.get("content_urls", {}).get("desktop", {}).get("page")}
    return None


def shorten(text, limit):
    if len(text) <= limit:
        return text
    cut = text[:limit]
    end = cut.rfind(". ")
    return cut[: end + 1] if end > 80 else cut.rstrip() + "…"


def get_place_info(lat, lon):
    key = (round(lat, 2), round(lon, 2))
    if key in _places:
        return _places[key]

    try:
        found = _lookup_town(lat, lon)
    except Exception:
        try:
            found = _lookup_town_photon(lat, lon)
        except Exception as exc:
            return {"name": "Your area", "error": f"Place lookup failed ({exc})."}

    address = found.get("address", {})
    tags = found.get("extratags") or {}
    name = found.get("name") or address.get("city") or address.get("town") or "Your area"
    region = address.get("county") or address.get("state")

    facts = []
    if region:
        facts.append(("Region", region))
    if address.get("country"):
        facts.append(("Country", address["country"]))
    if tags.get("population", "").isdigit():
        facts.append(("Population", f"{int(tags['population']):,}"))
    facts.append(("Coordinates", f"{lat:.3f}, {lon:.3f}"))

    place = {
        "name": name,
        "country": address.get("country", ""),
        "facts": facts,
        "summary": _wikipedia_summary(name, tags.get("wikipedia")),
    }
    _places[key] = place
    return place
