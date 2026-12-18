import json
import time

import tomtom
from genuine import plain
import urllib.parse
import urllib.request

API_URL = "https://photon.komoot.io/api/"
USER_AGENT = "FlowFind/0.1 (local traffic map)"
CACHE_SECONDS = 24 * 3600
MAX_RESULTS = 6
_cache = {}

ZOOM_FOR = {
    "country": 5, "state": 7, "county": 8, "region": 8,
    "city": 11.5, "town": 12.5, "village": 13.5, "district": 13.5, "locality": 13.5,
    "street": 15.5, "house": 17, "other": 15,
}

KIND_LABEL = {
    "country": "Country", "state": "Region", "county": "County", "region": "Region",
    "city": "City", "town": "Town", "village": "Village", "district": "District",
    "locality": "Place", "street": "Street", "house": "Address",
}


def describe(props):
    kind = KIND_LABEL.get(props.get("type"), "Place")
    where = [props.get(k) for k in ("city", "state", "country") if props.get(k) and props.get(k) != props.get("name")]
    return " · ".join(filter(None, [kind, ", ".join(dict.fromkeys(where))]))


def to_result(feature):
    props = feature["properties"]
    lon, lat = feature["geometry"]["coordinates"]
    name = props.get("name") or " ".join(filter(None, [props.get("street"), props.get("housenumber")]))
    result = {
        "name": name,
        "detail": describe(props),
        "lat": lat,
        "lon": lon,
        "zoom": ZOOM_FOR.get(props.get("type"), ZOOM_FOR["other"]),
    }
    extent = props.get("extent")
    if extent and props.get("type") in ("country", "state", "county", "region", "city", "town"):
        result["bounds"] = [[extent[0], extent[3]], [extent[2], extent[1]]]
    return result


_photon_down_until = [0.0]


def photon(query, near):
    params = {"q": query, "limit": MAX_RESULTS + 4, "lang": "en"}
    if near:
        params.update(lat=near[0], lon=near[1], location_bias_scale=0.3)
    request = urllib.request.Request(f"{API_URL}?{urllib.parse.urlencode(params)}",
                                     headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=4) as response:
        return json.load(response)["features"]


TOMTOM_KINDS = {
    "Country": ("Country", 5), "CountrySubdivision": ("Region", 7), "CountrySecondarySubdivision": ("County", 8),
    "Municipality": ("City", 12), "MunicipalitySubdivision": ("District", 13.5), "Neighbourhood": ("District", 14),
    "PostalCodeArea": ("Area", 13),
}


def from_tomtom(query, near):
    params = {"typeahead": "true", "limit": MAX_RESULTS, "language": "en-GB"}
    if near:
        params.update(lat=near[0], lon=near[1])
    data = tomtom.search(f"search/{urllib.parse.quote(query)}", params)
    results, seen = [], set()
    for r in data.get("results", []):
        address, kind = r.get("address", {}), r.get("type")
        if kind == "Geography":
            label, zoom = TOMTOM_KINDS.get(r.get("entityType"), ("Place", 12))
            field = r.get("entityType", "")[:1].lower() + r.get("entityType", "")[1:]
            name = address.get(field) or address.get("municipality") or address.get("freeformAddress", "")
        elif kind == "POI":
            label = (r["poi"].get("categories") or ["Place"])[0].replace("important tourist attraction", "attraction")
            label, zoom, name = label.capitalize(), 17, r["poi"]["name"]
        elif kind == "Street":
            label, zoom, name = "Street", 15.5, address.get("streetName", "")
        else:
            label, zoom = "Address", 17
            name = " ".join(filter(None, [address.get("streetName"), address.get("streetNumber")])) or address.get("freeformAddress", "")
        where = [address.get(k) for k in ("municipality", "countrySubdivision", "country") if address.get(k) and address.get(k) != name]
        result = {"name": name, "detail": " · ".join(filter(None, [label, ", ".join(dict.fromkeys(where))])),
                  "lat": r["position"]["lat"], "lon": r["position"]["lon"], "zoom": zoom}
        box = r.get("viewport") if kind == "Geography" else None
        if box:
            result["bounds"] = [[box["topLeftPoint"]["lon"], box["btmRightPoint"]["lat"]],
                                [box["btmRightPoint"]["lon"], box["topLeftPoint"]["lat"]]]
        if name and (name, result["detail"]) not in seen:
            seen.add((name, result["detail"]))
            results.append(result)
    return results


def towns_first(results, query):
    results = sorted(results, key=lambda r: not (plain(r["name"]) == plain(query) and r["detail"].startswith(("City", "Town"))))
    for area in [r for r in results if r["detail"].startswith(("County", "Region"))]:
        town = next((r for r in results if r["name"] == area["name"] and r["detail"].startswith(("City", "Town"))), None)
        if town and results.index(town) > results.index(area):
            results.remove(town)
            results.insert(results.index(area), town)
    return results


def search_places(query, near=None):
    query = " ".join(query.split())[:100]
    if len(query) < 2:
        return []
    key = (query.lower(), near and (round(near[0], 1), round(near[1], 1)))
    cached = _cache.get(key)
    if cached and time.time() - cached["at"] < CACHE_SECONDS:
        return cached["results"]

    try:
        if time.time() < _photon_down_until[0]:
            raise OSError("Photon was down a moment ago")
        features = photon(query, near)
    except Exception:
        _photon_down_until[0] = time.time() + 600
        results = towns_first(from_tomtom(query, near), query)
        _cache[key] = {"at": time.time(), "results": results}
        return results

    results, seen = [], set()
    for feature in features:
        props = feature["properties"]
        if props.get("type") == "house" and not props.get("housenumber"):
            continue
        result = to_result(feature)
        label = (result["name"], result["detail"])
        if result["name"] and label not in seen:
            seen.add(label)
            results.append(result)
    results = towns_first(results, query)[:MAX_RESULTS]

    _cache[key] = {"at": time.time(), "results": results}
    if len(_cache) > 500:
        _cache.pop(next(iter(_cache)))
    return results
