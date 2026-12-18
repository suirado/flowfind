import html
import json
import math
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed, wait
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path

from config import CACHE_DIR, TOWN, keep
import overture
import pictures
import tomtom
import view
from clock import now_at
from genuine import EAT, NOT_THEIRS, Area, check, one_of_each, own_site, photo_of, photos_around, plain, words

from traffic import metres_between

TABLES = json.loads((Path(__file__).parent / "data" / "explore-tables.json").read_text(encoding="utf-8"))

OVERPASS_URLS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter",
                 "https://overpass.private.coffee/api/interpreter"]
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
NOMINATIM_TERMS = TABLES["NOMINATIM_TERMS"]
DISK_CACHE = CACHE_DIR / "places"
USER_AGENT = "FlowFind/0.1 (local traffic map)"
RADIUS_M = 4000
CACHE_SECONDS = 6 * 3600
GOOGLE_KEY = os.environ.get("GOOGLE_PLACES_API_KEY", "")
GEMINI_KEY = os.environ.get("GEMINI_API_KEY", "")
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/"
GEMINI_MODELS = [m for m in (os.environ.get("GEMINI_MODEL"), "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-flash-latest") if m]

KINDS = {tuple(tag.split("=")): tuple(found) for tag, found in TABLES["KINDS"].items()}
KEEP_TAGS = ("cuisine", "opening_hours", "website", "phone", "wheelchair", "outdoor_seating",
             "takeaway", "diet:vegetarian", "diet:vegan", "wikipedia", "wikidata", "description",
             "image", "wikimedia_commons")
CACHE_VERSION = 8

_places_cache, _detail_cache = {}, {}


def fetch_json(url, data=None, headers=None, timeout=25):
    request = urllib.request.Request(url, data=data, headers={"User-Agent": USER_AGENT, **(headers or {})})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read(), strict=False)


def overpass_query(lat, lon):
    around = f"(around:{RADIUS_M},{lat},{lon})"
    groups = {}
    for key, value in KINDS:
        groups.setdefault(key, []).append(value)
    lines = [f'nwr["{key}"~"^({"|".join(values)})$"]["name"]{around};' for key, values in groups.items()]
    return f"[out:json][timeout:25];({''.join(lines)});out center tags 2500;"


def kind_of(tags):
    for (key, value), found in KINDS.items():
        if tags.get(key) == value:
            if value == "place_of_worship" and not any(k in tags for k in ("wikidata", "wikipedia", "heritage", "historic")):
                return None
            return found
    return None


def nice_kind(kind, tags):
    if kind == "Church":
        name = tags.get("name", "").lower()
        return ("Monastery" if "mănăstir" in name or "monast" in name or "kloster" in name
                else "Synagogue" if tags.get("religion") == "jewish" else "Mosque" if tags.get("religion") == "muslim"
                else "Church")
    cuisine = tags.get("cuisine", "").split(";")[0].replace("_", " ").strip()
    if cuisine and kind in ("Restaurant", "Fast food"):
        return f"{cuisine.capitalize()} {kind.lower()}" if kind == "Restaurant" else f"{kind} · {cuisine}"
    return kind


def address(tags):
    street = " ".join(filter(None, (tags.get("addr:street"), tags.get("addr:housenumber"))))
    return street or tags.get("addr:place", "")


def place_from(osm_type, osm_id, tags, point, found):
    return {
        "id": f"{osm_type[0]}{osm_id}",
        "name": tags["name"],
        "cat": found[0],
        "kind": nice_kind(found[1], tags),
        "point": point,
        "address": address(tags),
        "tags": {k: tags[k] for k in KEEP_TAGS if k in tags} | ({"website": tags["contact:website"]} if tags.get("contact:website") else {}),
    }


def from_overpass(lat, lon):
    body = urllib.parse.urlencode({"data": overpass_query(lat, lon)}).encode()
    pool = ThreadPoolExecutor(len(OVERPASS_URLS))
    jobs = [pool.submit(fetch_json, url, body, None, 15) for url in OVERPASS_URLS]
    data = None
    try:
        for job in as_completed(jobs, timeout=16):
            try:
                data = job.result()
                break
            except Exception:
                continue
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    if data is None:
        raise RuntimeError("no Overpass server answered")
    places = []
    for element in data.get("elements", []):
        tags = element.get("tags", {})
        found = kind_of(tags)
        spot = element if "lat" in element else element.get("center", {})
        if found and "lat" in spot:
            places.append(place_from(element["type"], element["id"], tags, [spot["lat"], spot["lon"]], found))
    return places


_nominatim_lock = threading.Lock()


_last_nominatim = [0.0]
_nominatim_pace = threading.Lock()


def nominatim_turn():
    with _nominatim_pace:
        wait = _last_nominatim[0] + 1.05 - time.time()
        if wait > 0:
            time.sleep(wait)
        _last_nominatim[0] = time.time()


def from_nominatim(lat, lon, terms=NOMINATIM_TERMS, pages=1, full=None):
    dlat = RADIUS_M / 111320
    dlon = dlat / max(0.2, math.cos(math.radians(lat)))
    box = ",".join(str(round(v, 4)) for v in (lon - dlon, lat + dlat, lon + dlon, lat - dlat))
    failures = [0]

    def page(term, skip):
        params = {"format": "jsonv2", "amenity": term, "viewbox": box, "bounded": 1,
                  "limit": 50, "extratags": 1, "addressdetails": 1}
        if skip:
            params["exclude_place_ids"] = ",".join(map(str, skip))
        for attempt in (1, 2, 3):
            if failures[0] >= 3:
                return []
            nominatim_turn()
            try:
                return fetch_json(f"{NOMINATIM_URL}?{urllib.parse.urlencode(params)}", timeout=15)
            except Exception:
                time.sleep(2 * attempt)
        failures[0] += 1
        return []

    def search(term):
        results, skip = [], []
        for n in range(pages):
            batch = page(term, skip)
            results += batch
            skip += [r["place_id"] for r in batch]
            if len(batch) < 50:
                break
            if n == pages - 1 and full is not None:
                full.append(term)
        return results

    places = []
    with _nominatim_lock, ThreadPoolExecutor(6) as pool:
        for results in pool.map(search, terms):
            for r in results:
                addr = r.get("address", {})
                tags = {**(r.get("extratags") or {}), "name": r.get("name"),
                        "addr:street": addr.get("road"), "addr:housenumber": addr.get("house_number")}
                found = KINDS.get((r.get("category"), r.get("type")))
                if found and r.get("name") and kind_of({**tags, r["category"]: r["type"]}):
                    places.append(place_from(r["osm_type"], r["osm_id"], tags, [float(r["lat"]), float(r["lon"])], found))
    return places


WIKIDATA_KINDS = json.loads((Path(__file__).parent / "data" / "wikidata-kinds.json").read_text(encoding="utf-8"))


def from_wikidata(lat, lon):
    query = """SELECT ?item ?itemLabel ?coord ?image ?typeLabel WHERE {
      SERVICE wikibase:around { ?item wdt:P625 ?coord.
        bd:serviceParam wikibase:center "Point(%s %s)"^^geo:wktLiteral. bd:serviceParam wikibase:radius "%s". }
      ?item wdt:P31 ?type; wikibase:sitelinks ?links. FILTER(?links > 0)
      FILTER NOT EXISTS { ?item wdt:P576 ?demolished }
      OPTIONAL { ?item wdt:P18 ?image }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "ro,en". }
    }""" % (lon, lat, RADIUS_M / 1000)
    data = fetch_json("https://query.wikidata.org/sparql?" + urllib.parse.urlencode({"query": query, "format": "json"}),
                      headers={"Accept": "application/sparql-results+json"}, timeout=40)
    places = {}
    for row in data["results"]["bindings"]:
        qid = row["item"]["value"].rsplit("/", 1)[-1]
        name, kind = row["itemLabel"]["value"], row.get("typeLabel", {}).get("value", "").lower()
        found = next(((cat, label) for word, cat, label in WIKIDATA_KINDS if word in kind), None)
        point = re.findall(r"-?\d+\.?\d*", row["coord"]["value"])
        if not found or qid in places or name == qid or len(point) < 2:
            continue
        places[qid] = {**place_from("w", qid[1:], {"name": name, "wikidata": qid}, [float(point[1]), float(point[0])], found),
                       "id": qid}
        if "image" in row:
            places[qid]["photo"] = commons_url(urllib.parse.unquote(row["image"]["value"].rsplit("/", 1)[-1]))
    return list(places.values())


TOMTOM_KINDS = [7315, 9376, 9379, 7376, 7317, 9362008, 9362004, 9362007, 9927]
TOMTOM_REQUESTS_PER_AREA = 30
DAY_CODES = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]


def tomtom_hours(poi):
    days = {}
    for span in poi.get("openingHours", {}).get("timeRanges", []):
        start, end = span["startTime"], span["endTime"]
        first, last = (datetime.strptime(t["date"], "%Y-%m-%d") for t in (start, end))
        if (last - first).days > 1:
            return "24/7"
        day = DAY_CODES[datetime.strptime(start["date"], "%Y-%m-%d").weekday()]
        to = "24:00" if end["date"] != start["date"] and end["hour"] == 0 and end["minute"] == 0 else f"{end['hour']:02}:{end['minute']:02}"
        days.setdefault(day, []).append(f"{start['hour']:02}:{start['minute']:02}-{to}")
    return "; ".join(f"{day} {','.join(spans)}" for day, spans in days.items())


def tomtom_kind(poi):
    code = ((poi.get("classifications") or [{}])[0].get("code") or "").upper()
    cats = [c.lower() for c in poi.get("categories", [])]
    specific = next((c for c in cats if c not in ("restaurant", "café/pub", "nightlife", "important tourist attraction",
                                                  "park & recreation area", "tourist attraction")), "")
    if code == "RESTAURANT":
        if "ice cream" in specific:
            return "cafe", "Ice cream"
        if "banquet" in specific:
            return "food", "Banquet hall"
        if "fast food" in cats:
            return "food", "Fast food"
        return "food", f"{specific.capitalize()} restaurant" if specific and "restaurant" not in specific else (specific.capitalize() or "Restaurant")
    if code == "CAFE_PUB":
        if "internet café" in cats:
            return None
        if any(c in cats for c in ("pub", "microbrewery")):
            return "drinks", "Microbrewery" if "microbrewery" in cats else "Pub"
        return "cafe", "Tea house" if "tea house" in cats else "Coffee shop" if "coffee shop" in cats else "Café"
    if code == "NIGHTLIFE":
        return "drinks", (specific or "bar").capitalize().replace("Disco club", "Club")
    if code in ("IMPORTANT_TOURIST_ATTRACTION", "TOURIST_ATTRACTION"):
        return "sights", (specific or "attraction").capitalize()
    if code == "MUSEUM":
        return "museums", "Museum"
    if code == "PARK_RECREATION_AREA":
        return ("parks", "Park") if "park" in cats else ("sights", (specific or "historic site").capitalize())
    if code.startswith("ZOOS"):
        return "parks", "Botanical garden" if "botanical" in " ".join(cats) else "Zoo"
    return None


def tomtom_first(lat, lon):
    params = {"lat": lat, "lon": lon, "radius": RADIUS_M, "limit": 100, "language": "en-GB",
              "categorySet": ",".join(map(str, TOMTOM_KINDS)), "openingHours": "nextSevenDays"}
    results = tomtom.search("nearbySearch/", params).get("results", [])
    return tomtom_places(results, lat, lon), len(results) >= 100


def from_tomtom(lat, lon, found):
    budget = [min(TOMTOM_REQUESTS_PER_AREA, tomtom.search_left())]

    def ask_circle(kind, at, radius, depth=0):
        if budget[0] <= 0:
            return
        budget[0] -= 1
        params = {"lat": at[0], "lon": at[1], "radius": int(radius), "limit": 100,
                  "categorySet": kind, "openingHours": "nextSevenDays", "language": "en-GB"}
        for attempt in (1, 2, 3):
            try:
                data = tomtom.search("nearbySearch/", params)
                break
            except tomtom.SearchBudgetSpent:
                return
            except Exception:
                if attempt == 3:
                    return
                time.sleep(0.6 * attempt)
        results = data.get("results", [])
        for r in results:
            found[r["id"]] = r
        if len(results) >= 100 and depth < 2 and radius > 600:
            step_lat = radius / 2 / 111320
            step_lon = step_lat / max(0.2, math.cos(math.radians(at[0])))
            for dy, dx in ((1, 1), (1, -1), (-1, 1), (-1, -1)):
                ask_circle(kind, (at[0] + dy * step_lat, at[1] + dx * step_lon), radius * 0.72, depth + 1)

    with ThreadPoolExecutor(3) as pool:
        list(pool.map(lambda kind: ask_circle(kind, (lat, lon), RADIUS_M), TOMTOM_KINDS))


def tomtom_places(results, lat, lon):
    places = []
    for r in results:
        poi, address = r.get("poi", {}), r.get("address", {})
        kind = tomtom_kind(poi)
        point = [r["position"]["lat"], r["position"]["lon"]]
        if not kind or not poi.get("name") or metres_between([lat, lon], point) > RADIUS_M:
            continue
        tags = {"name": poi["name"], "addr:street": address.get("streetName"), "addr:housenumber": address.get("streetNumber")}
        if poi.get("url"):
            tags["website"] = poi["url"] if poi["url"].startswith("http") else f"http://{poi['url']}"
        if poi.get("phone"):
            tags["phone"] = poi["phone"]
        hours = tomtom_hours(poi)
        if hours:
            tags["opening_hours"] = hours
        place = place_from("tomtom", r["id"], tags, point, kind)
        place["kind"] = kind[1]
        places.append(place)
    return places


def same_place(a, b):
    x, y = plain(a["name"]), plain(b["name"])
    similar = x == y or (min(len(x), len(y)) >= 5 and (x in y or y in x))
    return similar and metres_between(a["point"], b["point"]) < 150


def merge(places, extra):
    by_item = {p["tags"].get("wikidata"): p for p in places if p["tags"].get("wikidata")}
    for item in extra:
        twin = by_item.get(item["tags"]["wikidata"]) or next(
            (p for p in places if plain(p["name"]) == plain(item["name"]) and metres_between(p["point"], item["point"]) < 250), None)
        if twin:
            twin.setdefault("photo", item.get("photo"))
            twin["tags"].setdefault("wikidata", item["tags"]["wikidata"])
        else:
            places.append(item)
    return places


COMMONS_FILE = "https://commons.wikimedia.org/wiki/Special:FilePath/"


def commons_url(name, width=480):
    name = name.removeprefix("File:").strip()
    return f"{COMMONS_FILE}{urllib.parse.quote(name)}?width={width}"


def add_photos(places):
    wanted = {}
    for place in places:
        tags = place["tags"]
        if tags.get("wikimedia_commons", "").startswith("File:"):
            place["photo"] = commons_url(tags["wikimedia_commons"])
        elif re.match(r"https?://\S+\.(jpe?g|png|webp)$", tags.get("image", ""), re.I):
            place["photo"] = tags["image"]
        elif tags.get("wikidata", "").startswith("Q"):
            wanted.setdefault(tags["wikidata"], []).append(place)
    ids = list(wanted)
    for start in range(0, len(ids), 50):
        query = urllib.parse.urlencode({"action": "wbgetentities", "ids": "|".join(ids[start:start + 50]),
                                        "props": "claims", "format": "json"})
        try:
            entities = fetch_json(f"https://www.wikidata.org/w/api.php?{query}", timeout=20).get("entities", {})
        except Exception:
            continue
        for qid, entity in entities.items():
            image = entity.get("claims", {}).get("P18")
            if image:
                for place in wanted.get(qid, []):
                    place["photo"] = commons_url(image[0]["mainsnak"]["datavalue"]["value"])


def add_article_photos(places):
    wanted = {}
    for place in places:
        lang, _, title = place["tags"].get("wikipedia", "").partition(":")
        if title and not place.get("photo") and re.fullmatch(r"[a-z-]{2,10}", lang):
            wanted.setdefault(lang, {}).setdefault(title.replace("_", " "), []).append(place)
    for lang, titles in wanted.items():
        names = list(titles)
        for start in range(0, len(names), 50):
            query = urllib.parse.urlencode({"action": "query", "titles": "|".join(names[start:start + 50]), "prop": "pageimages", "piprop": "thumbnail",
                                            "pithumbsize": 960, "pilimit": 50, "redirects": 1, "format": "json"})
            try:
                found = fetch_json(f"https://{lang}.wikipedia.org/w/api.php?{query}", timeout=15)["query"]
            except Exception:
                continue
            moved = {m["to"]: m["from"] for m in found.get("normalized", []) + found.get("redirects", [])}
            for page in found.get("pages", {}).values():
                picture = page.get("thumbnail", {})
                if picture.get("width", 0) >= 500 and not re.search(r"\.svg|coat_of|stema|logo|map", picture["source"], re.I):
                    for place in titles.get(page["title"]) or titles.get(moved.get(page["title"]), []):
                        place["photo"] = picture["source"]


def add_nearby_photos(places, photos):
    for place in places:
        if not place.get("photo"):
            file = photo_of(place, photos)
            if file:
                place["photo"] = commons_url(file)


_area_locks = {}
_overpass_down_until = 0.0
REUSE_M = 1200


def fresh(cached):
    return cached and time.time() - cached["at"] < CACHE_SECONDS and cached.get("v") == CACHE_VERSION


def cached_area(lat, lon):
    key = (round(lat, 2), round(lon, 2))
    for k in [key, *_places_cache, *[tuple(map(float, f.stem.split("_"))) for f in DISK_CACHE.glob("*_*.json")]]:
        if metres_between([lat, lon], list(k)) > REUSE_M:
            continue
        cached = _places_cache.get(k)
        disk = DISK_CACHE / f"{k[0]}_{k[1]}.json"
        if not cached and disk.exists():
            cached = {**json.loads(disk.read_text(encoding="utf-8")), "more": False}
        if fresh(cached):
            _places_cache[k] = cached
            return k, cached
    return None, None


def osm_places(key, busy, paged=True):
    global _overpass_down_until
    if time.time() > _overpass_down_until:
        try:
            return from_overpass(*key)
        except Exception:
            _overpass_down_until = time.time() + 600
    return from_nominatim(*key, full=busy if paged else None)


OSM_EXTRAS = ("wikidata", "wikipedia", "cuisine", "outdoor_seating", "takeaway", "diet:vegetarian", "diet:vegan",
              "wheelchair", "image", "wikimedia_commons", "website", "phone", "opening_hours", "description")


def add_osm(places, osm):
    for item in osm:
        twin = next((p for p in places if p["cat"] == item["cat"] and same_place(p, item)), None)
        if twin:
            twin["osm"] = True
            for key in OSM_EXTRAS:
                if item["tags"].get(key) and not twin["tags"].get(key):
                    twin["tags"][key] = item["tags"][key]
            if item.get("photo") and not twin.get("photo"):
                twin["photo"] = item["photo"]
        else:
            places.append(item)
    return places


def unique(places):
    seen, kept = set(), []
    for place in places:
        name = re.sub(r"\W", "", plain(place["name"]))
        spots = [(name, round(place["point"][0] * 500) + a, round(place["point"][1] * 350) + b) for a in (-1, 0, 1) for b in (-1, 0, 1)]
        if not seen.intersection(spots):
            seen.add(spots[4])
            kept.append(place)
    return kept


def load_area(key):
    pool = ThreadPoolExecutor(5)
    busy, complete, full = [], True, False
    sights = pool.submit(from_wikidata, *key)
    try:
        places, full = tomtom_first(*key)
        osm = pool.submit(osm_places, key, busy, False)
    except Exception as exc:
        print(f"TomTom places skipped: {exc!r}", flush=True)
        osm, complete = None, not tomtom.TOMTOM_API_KEY
        places = osm_places(key, busy)
        if not places:
            raise RuntimeError("no places")
    raw = unique(places)
    cached = {"at": time.time() - (0 if complete else CACHE_SECONDS - 300), "places": check(raw), "v": CACHE_VERSION, "more": True}
    _places_cache[key] = cached
    if len(_places_cache) > 30:
        _places_cache.pop(next(iter(_places_cache)))
    found = {}
    rest = pool.submit(from_tomtom, *key, found) if full else None
    others = pool.submit(lambda: Area(overture.around(*key, RADIUS_M)))
    photos = pool.submit(photos_around, *key, RADIUS_M, fetch_json)

    def with_found(now):
        have = {p["id"] for p in now}
        return now + [p for p in tomtom_places(list(found.values()), *key) if p["id"] not in have]

    def add_rest(now):
        shown = 0
        while not rest.done():
            if len(found) > shown:
                shown = len(found)
                cached["places"] = check(unique(with_found(copies(now))), others.result(timeout=40))
            wait([rest], timeout=0.7)
        return with_found(now)

    def add_own_pictures(now):
        add_photos(now)
        add_article_photos(now)
        return now

    def add_pictures(now):
        add_nearby_photos(now, photos.result(timeout=90))
        return now

    def read_sites(now):
        sure = {p["id"] for p in check(copies(now), others.result())}
        list(_photo_pool.map(look_for_photo, {own_site(p) for p in now if p["id"] not in sure and p["cat"] in EAT} - {"", *_site_photos}))
        return now

    def later():
        nonlocal raw
        steps = [(True, lambda now: now), (full, add_rest),
                 (True, lambda now: merge(now, sights.result(timeout=45))),
                 (osm, lambda now: add_osm(now, osm.result(timeout=120))),
                 (busy and not osm, lambda now: add_osm(now, from_nominatim(*key, terms=busy, pages=6))),
                 (True, add_own_pictures), (True, add_pictures), (True, read_sites)]
        for wanted, step in steps:
            if not wanted:
                continue
            try:
                raw = unique(step(copies(raw)))
            except Exception as exc:
                if step is add_pictures:
                    cached["at"] = time.time() - CACHE_SECONDS + 600
                print(f"Area {key}: one source skipped: {exc!r}", flush=True)
            try:
                second = others.result(timeout=40)
            except Exception as exc:
                second = None
                print(f"Area {key}: no second opinion: {exc!r}", flush=True)
            cached["places"] = check(copies(raw), second, lambda url: _site_photos.get(url, False) is not False)
        cached["more"] = False
        if complete and second:
            keep(DISK_CACHE / f"{key[0]}_{key[1]}.json", json.dumps(cached, ensure_ascii=False))
    threading.Thread(target=later, daemon=True).start()
    return cached


def copies(places):
    return [dict(p, tags=dict(p["tags"])) for p in places]


def area_still_loading(lat, lon, box=None):
    if box and not view.look(box, fetch_json)["done"]:
        return True
    return not (box and view.is_wide(box)) and bool((cached_area(lat, lon)[1] or {}).get("more"))


def saved_in(box):
    near = [k for k in {*_places_cache, *(tuple(map(float, f.stem.split("_"))) for f in DISK_CACHE.glob("*_*.json"))}
            if box[0] - 0.04 < k[0] < box[2] + 0.04 and box[1] - 0.06 < k[1] < box[3] + 0.06]
    return unique([p for k in near for p in (cached_area(*k)[1] or {"places": []})["places"]])


def first_look(lat, lon, box):
    seen, until = view.look(box, fetch_json), time.time() + 8
    while not seen["read"] and time.time() < until:
        time.sleep(0.1)
    return describe(view.spread(box, saved_in(box), list(seen["places"]), False), lat, lon)


def more_places(lat, lon, box, have, patience=20):
    until = time.time() + patience
    while True:
        places, more = nearby_places(lat, lon, box), area_still_loading(lat, lon, box)
        if not more or len(places) >= have + max(5, have // 10) or time.time() > until:
            return places, more
        time.sleep(0.5)


def nearby_places(lat, lon, box=None):
    if box and view.is_wide(box):
        seen = view.look(box, fetch_json)
        for _ in range(40):
            if len(seen["places"]) >= 40 or seen["read"]:
                break
            time.sleep(0.1)
        found = view.spread(box, saved_in(box), list(seen["places"]), False)
    else:
        found = around_point(lat, lon)
        if box:
            near = [p for p in found if view.inside(box, p["point"])]
            found = view.spread(box, near if len(near) >= 60 else found, list(view.look(box, fetch_json)["places"]), True)
    return describe(found, lat, lon)


def around_point(lat, lon):
    key, cached = cached_area(lat, lon)
    if not cached:
        key = (round(lat, 2), round(lon, 2))
        with _area_locks.setdefault(key, threading.Lock()):
            _, cached = cached_area(lat, lon)
            if not cached:
                cached = load_area(key)
    return cached["places"]


def site_of(places):
    def its_own(p):
        host = re.sub(r"\W", "", urllib.parse.urlsplit(own_site(p)).netloc)
        return any(len(w) >= 4 and w in host for w in words(p["name"]) - {"cluj", "napoca", plain(TOWN["name"])})
    return {p["id"]: own_site(p) if p["cat"] in EAT or its_own(p) else "" for p in places}


_known = {}


def known_place(id, lat, lon):
    return _known.get(id) or next((p for p in nearby_places(lat, lon) if p["id"] == id), None)


def describe(places, lat, lon):
    places, now = one_of_each(copies(places)), now_at(lat, lon)
    sites = site_of(places)
    if len(_known) > 20000:
        _known.clear()
    for place in places:
        place["metres"] = round(metres_between([lat, lon], place["point"]))
        closes = open_now(place["tags"].get("opening_hours", ""), now, until=True)
        place["open_now"] = bool(closes) if closes is not None else None
        place["closes"] = closes or None
        place["today"] = today_hours(place["tags"].get("opening_hours", ""), now)
        place["site_photo"] = _site_photos.get(sites[place["id"]]) or None
        place.pop("nearest", None)
    places = sorted(places, key=lambda p: p["metres"])
    add_highlights(places)
    _known.update((p["id"], p) for p in places)
    return places


CUISINES = json.loads((Path(__file__).parent / "data" / "cuisines.json").read_text(encoding="utf-8"))
SINGULAR = {"food": "place to eat", "cafe": "café", "drinks": "bar", "sights": "sight", "museums": "museum", "parks": "park"}


def add_highlights(places):
    first = set()
    for place in places:
        if place["cat"] not in first:
            first.add(place["cat"])
            place["nearest"] = True
    for place in places:
        tags, found = place["tags"], []
        if place.get("nearest"):
            found.append(f"Nearest {SINGULAR[place['cat']]}")
        cuisine = tags.get("cuisine", "").split(";")[0].strip()
        if cuisine in CUISINES:
            found.append(CUISINES[cuisine])
        if place.get("closes") == "24:00":
            found.append("Open 24/7")
        if tags.get("outdoor_seating") == "yes":
            found.append("Terrace")
        if tags.get("diet:vegan") in ("yes", "only"):
            found.append("Vegan options")
        elif tags.get("diet:vegetarian") in ("yes", "only"):
            found.append("Veggie options")
        if place["cat"] in ("sights", "museums") and ("wikipedia" in tags or "wikidata" in tags):
            found.append("Famous landmark")
        if tags.get("wheelchair") == "yes":
            found.append("Step-free")
        place["highlights"] = found[:3]


DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]


def open_now(text, now=None, until=False):
    if not text:
        return None
    if text.strip() == "24/7" or re.fullmatch(r"\w\w 00:00-24:00", text.strip()):
        return "24:00" if until else True
    now = now or datetime.now()
    today, minute = DAYS[now.weekday()], now.hour * 60 + now.minute
    result = None
    for rule in text.split(";"):
        match = re.fullmatch(r"\s*([A-Za-z,\- ]+?)?\s*((?:\d\d:\d\d-\d\d:\d\d,?\s*)+|off|closed)\s*", rule)
        if not match:
            return None
        days, hours = match.group(1), match.group(2)
        if days and not day_matches(days.strip(), today):
            continue
        result = result or False
        if hours in ("off", "closed"):
            result = False
            continue
        for span in re.findall(r"(\d\d):(\d\d)-(\d\d):(\d\d)", hours):
            start, end = int(span[0]) * 60 + int(span[1]), int(span[2]) * 60 + int(span[3])
            if start <= minute < end or (end <= start and (minute >= start or minute < end)):
                result = f"{span[2]}:{span[3]}" if until else True
    return result


def today_hours(text, now):
    if open_now(text, now) is None:
        return None
    if text.strip() == "24/7":
        return [["00:00", "24:00"]]
    spans = []
    for rule in text.split(";"):
        days, hours = re.fullmatch(r"\s*([A-Za-z,\- ]+?)?\s*((?:\d\d:\d\d-\d\d:\d\d,?\s*)+|off|closed)\s*", rule).groups()
        if not days or day_matches(days.strip(), DAYS[now.weekday()]):
            spans = [list(span) for span in re.findall(r"(\d\d:\d\d)-(\d\d:\d\d)", hours)]
    return spans


def day_matches(days, today):
    for part in days.split(","):
        part = part.strip()
        if "-" in part:
            first, last = part.split("-")
            if first in DAYS and last in DAYS:
                a, b, t = DAYS.index(first), DAYS.index(last), DAYS.index(today)
                if (a <= t <= b) if a <= b else (t >= a or t <= b):
                    return True
        elif part == today:
            return True
    return False


def wikipedia_summary(tags):
    lang, page = "", ""
    if tags.get("wikidata"):
        entity = fetch_json(f"https://www.wikidata.org/wiki/Special:EntityData/{tags['wikidata']}.json")
        links = next(iter(entity["entities"].values())).get("sitelinks", {})
        for wiki in ("enwiki", "rowiki"):
            if wiki in links:
                lang, page = wiki[:2], links[wiki]["title"]
                break
    if not page:
        lang, _, page = tags.get("wikipedia", "").partition(":")
    if not page:
        return None
    data = fetch_json(f"https://{lang}.wikipedia.org/api/rest_v1/page/summary/{urllib.parse.quote(page)}")
    return {"text": data.get("extract", ""), "url": data.get("content_urls", {}).get("desktop", {}).get("page"),
            "image": data.get("thumbnail", {}).get("source")}


def google_reviews(name, point):
    body = json.dumps({"textQuery": name, "maxResultCount": 1, "locationBias": {
        "circle": {"center": {"latitude": point[0], "longitude": point[1]}, "radius": 150}}}).encode()
    fields = "places.displayName,places.rating,places.userRatingCount,places.reviews,places.googleMapsUri,places.priceLevel"
    data = fetch_json("https://places.googleapis.com/v1/places:searchText", body, {
        "Content-Type": "application/json", "X-Goog-Api-Key": GOOGLE_KEY, "X-Goog-FieldMask": fields})
    found = (data.get("places") or [None])[0]
    if not found:
        return None
    return {
        "rating": found.get("rating"), "count": found.get("userRatingCount", 0),
        "url": found.get("googleMapsUri"), "price": found.get("priceLevel"),
        "reviews": [{
            "author": r.get("authorAttribution", {}).get("displayName", "A Google user"),
            "author_url": r.get("authorAttribution", {}).get("uri"),
            "photo": r.get("authorAttribution", {}).get("photoUri"),
            "stars": r.get("rating"), "when": r.get("relativePublishTimeDescription", ""),
            "text": (r.get("text") or r.get("originalText") or {}).get("text", ""),
        } for r in found.get("reviews", [])],
    }


NOT_A_PHOTO = re.compile(r"casino|slots?\b|enovathemes|/wiki/File:|logo|icon|sprite|avatar|flag|banner-cookie|placeholder|pattern|\bbg\b|badge|stars?\b|payment|anpc|"
                         r"-\d{2,3}x\d{2,3}\.|\b\d{2,3}x\d{2,3}\.|\.(?:svg|gif)\b", re.I)


def site_photos(url):
    if not url.startswith(("http://", "https://")):
        url = "https://" + url
    if NOT_THEIRS.search(url):
        return []
    page, home = read_page(url)
    found = pictures.best_of(photos_in(page, home))
    if not found:
        link = next((urllib.parse.urljoin(home, m) for m in re.findall(r"""<a[^>]+href=["']([^"'#]+)["']""", page, re.I)
                     if re.search(r"galer|gallery|foto|photo|poze|meniu|menu|despre|about", m, re.I)), "")
        if urllib.parse.urlsplit(link).netloc == urllib.parse.urlsplit(home).netloc:
            found = pictures.best_of(photos_in(*read_page(link)))
    return found


def read_page(url):
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "text/html"})
    with urllib.request.urlopen(request, timeout=6) as response:
        if NOT_THEIRS.search(response.geturl()):
            raise ValueError("not their site")
        if "html" not in response.headers.get("Content-Type", ""):
            return "", url
        return html.unescape(response.read(400_000).decode("utf-8", "ignore").replace("\\/", "/")), response.geturl()


def photos_in(page, home):
    shared = [m.group(1) for tag in re.findall(r"<meta[^>]+>", page, re.I)
              if re.search(r"""["'](og:image|twitter:image)(:src)?["']""", tag, re.I)
              for m in [re.search(r"""content=["']([^"']+)["']""", tag, re.I)] if m]
    listed = re.findall(r"""[^"'()\s,\\<>]{4,300}\.(?:jpe?g|webp|avif)(?!\w)""", page, re.I)
    drawn = re.findall(r"""[^"'()\s,\\<>]{4,300}/uploads/[^"'()\s,\\<>]{4,200}\.png""", page, re.I)
    found = []
    for src in shared + listed + drawn:
        src = urllib.parse.urljoin(home, src.strip())
        if src.startswith("http") and not NOT_A_PHOTO.search(src) and not NOT_THEIRS.search(src):
            found.append(urllib.parse.quote(src, safe=":/?&=%@+,;#~!$'()*[]"))
    return found


SITE_PHOTOS_FILE = CACHE_DIR / "website-photos-6.json"
if SITE_PHOTOS_FILE.exists() and time.time() - SITE_PHOTOS_FILE.stat().st_ctime > 30 * 86400:
    SITE_PHOTOS_FILE.unlink()
_site_photos = json.loads(SITE_PHOTOS_FILE.read_text(encoding="utf-8")) if SITE_PHOTOS_FILE.exists() else {}
_site_lock = threading.Lock()
_photo_pool = ThreadPoolExecutor(36)
_looking = {}


def look_for_photo(website):
    try:
        photo = pictures.pick(website, site_photos(website), gemini_call if GEMINI_KEY else None)
    except Exception as exc:
        photo = None if getattr(exc, "code", 0) in (401, 403, 429) or "CERTIFICATE" in repr(exc) else False
    with _site_lock:
        _site_photos[website] = photo
        _looking.pop(website, None)


def area_photos(lat, lon, box=None):
    places = [p for p in nearby_places(lat, lon, box) if not p.get("photo")]
    sites = site_of(places)
    same = {words(p["name"]): sites[p["id"]] for p in places if sites[p["id"]]}
    places = [{**p, "tags": {"website": sites[p["id"]] or same[words(p["name"])]}} for p in places if sites[p["id"]] or words(p["name"]) in same]
    websites = list(dict.fromkeys(map(own_site, places)))
    with _site_lock:
        todo = [w for w in websites if w not in _site_photos]
        for website in todo[:60]:
            if website not in _looking:
                _looking[website] = _photo_pool.submit(look_for_photo, website)
        jobs = [_looking[w] for w in todo if w in _looking]
    if jobs:
        wait(jobs, timeout=2.5)
        with _site_lock:
            keep(SITE_PHOTOS_FILE, json.dumps({w: url for w, url in _site_photos.items() if w not in pictures.unseen}))
    photos = {p["id"]: _site_photos.get(own_site(p)) for p in places}
    return {"photos": {id: url for id, url in photos.items() if url}, "left": sum(w not in _site_photos for w in websites)}


def place_details(place):
    cached = _detail_cache.get(place["id"])
    if cached and time.time() - cached["at"] < 24 * 3600:
        return cached["data"]
    data = {"about": None, "reviews": None, "reviews_source": "google" if GOOGLE_KEY else None}
    try:
        data["about"] = wikipedia_summary(place["tags"])
    except Exception:
        pass
    if not place.get("photo") and not (data["about"] or {}).get("image") and place["tags"].get("website"):
        try:
            data["photo"] = _site_photos.get(own_site(place)) or None
        except Exception:
            pass
    if GOOGLE_KEY:
        try:
            data["reviews"] = google_reviews(place["name"], place["point"])
        except Exception:
            data["reviews_error"] = "Reviews couldn't be loaded right now."
    _detail_cache[place["id"]] = {"at": time.time(), "data": data}
    return data


WORDS = TABLES["WORDS"]


def match_words(query, places, limit=6):
    words = [w for w in re.findall(r"\w+", query.lower()) if len(w) > 2]
    scored = []
    for place in places:
        text = " ".join([place["name"], place["kind"], place["tags"].get("cuisine", "")]).lower()
        score = sum(2 for w in words if w in text)
        score += sum(2 for w in words for hint in WORDS[place["cat"]] if w.startswith(hint[:5]))
        if place.get("open_now"):
            score += 0.5
        if score:
            scored.append((score - place["metres"] / 700, place))
    scored.sort(key=lambda pair: -pair[0])
    return [{"id": p["id"], "reason": f"{p['kind']}, {p['metres']} m away"} for _, p in scored[:limit]]


ASK_SCHEMA = TABLES["ASK_SCHEMA"]
ASK_RULES = TABLES["ASK_RULES"]
CAT_NAMES = TABLES["CAT_NAMES"]
_answers = {}


class AiLimit(Exception):
    pass


def gemini_call(payload, timeout=9, budget=16):
    start, last = time.time(), None
    for attempt in (1, 2):
        for model in GEMINI_MODELS:
            if time.time() - start > budget:
                break
            for config in ({"thinkingConfig": {"thinkingLevel": "minimal"}}, {}):
                body = {**payload, "generationConfig": {**payload["generationConfig"], **config}}
                try:
                    return fetch_json(f"{GEMINI_URL}{model}:generateContent", json.dumps(body).encode(),
                                      {"Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY},
                                      timeout=min(timeout, max(2, budget - (time.time() - start))))
                except urllib.error.HTTPError as exc:
                    last = exc
                    if exc.code == 400 and config:
                        continue
                    if exc.code not in (404, 429, 500, 503):
                        raise
                    break
                except (TimeoutError, urllib.error.URLError) as exc:
                    last = exc
                    break
        if time.time() - start > budget / 2:
            break
        time.sleep(1)
    if isinstance(last, urllib.error.HTTPError) and last.code == 429:
        raise AiLimit from last
    raise last or RuntimeError("no model answered")


def shortlist(query, places, size=70):
    words = [w for w in re.findall(r"\w+", query.lower()) if len(w) > 2]
    wanted = {cat for cat, hints in WORDS.items() for w in words for hint in hints if w.startswith(hint[:5])}
    named = [p for p in places if any(w in p["name"].lower() or w in p["kind"].lower() for w in words)]
    first = named + [p for p in places if p["cat"] in wanted]
    seen, picked = set(), []
    for p in first[:size - 15] + places:
        if p["id"] not in seen:
            seen.add(p["id"])
            picked.append(p)
        if len(picked) >= size:
            break
    return picked


def ask_gemini(query, places, weather, now):
    places = shortlist(query, places)
    listing = "\n".join(
        f"{n} | {p['name']} | {CAT_NAMES[p['cat']]} | {p['kind']} | {p['metres']} m"
        + (" | open now" if p.get("open_now") else " | closed now" if p.get("open_now") is False else "")
        + (" | vegetarian options" if p["tags"].get("diet:vegetarian") in ("yes", "only") else "")
        + (" | outdoor seating" if p["tags"].get("outdoor_seating") == "yes" else "")
        + (" | on Wikipedia" if "wikipedia" in p["tags"] or "wikidata" in p["tags"] else "")
        for n, p in enumerate(places, 1))
    sky = f"{weather['condition']}, {weather['temperature']}°C" if weather else "unknown"
    body = {
        "systemInstruction": {"parts": [{"text": ASK_RULES}]},
        "contents": [{"role": "user", "parts": [{"text": f"It is {now:%A %H:%M}. Weather: {sky}.\nRequest: {query}\n\nPlaces (number | name | type | kind | distance):\n{listing}"}]}],
        "generationConfig": {"responseMimeType": "application/json", "responseSchema": ASK_SCHEMA, "temperature": 0.3,
                             "maxOutputTokens": 600},
    }
    data = gemini_call(body)
    answer = json.loads(data["candidates"][0]["content"]["parts"][0]["text"])
    by_number = {str(n): p["id"] for n, p in enumerate(places, 1)}
    answer["picks"] = [{"id": by_number[str(pick.get("id")).strip()], "reason": pick.get("reason", "")}
                       for pick in answer["picks"] if str(pick.get("id")).strip() in by_number][:6]
    return answer


def ask(query, lat, lon, weather=None, quick=False, box=None):
    places = nearby_places(lat, lon, box)
    if quick:
        return {"summary": "", "picks": match_words(query, places), "ai": None}
    key = (query.lower(), round(lat, 2), round(lon, 2), box)
    if key in _answers and time.time() - _answers[key]["at"] < 1800:
        return _answers[key]["data"]
    note = None
    if GEMINI_KEY:
        try:
            data = {**ask_gemini(query, places, weather, now_at(lat, lon)), "ai": "Gemini"}
            _answers[key] = {"at": time.time(), "data": data}
            return data
        except AiLimit:
            note = "The free AI allowance is used up for now, so these are keyword matches."
        except Exception as exc:
            print(f"AI search failed: {exc!r}", flush=True)
            note = "The AI didn't answer, so these are keyword matches."
    picks = match_words(query, places)
    summary = note or ("Here's what matches nearby." if picks else "Nothing nearby matches that. Try other words.")
    return {"summary": summary, "picks": picks, "ai": None}
