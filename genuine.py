import json
import re
import threading
import time
import unicodedata
import urllib.parse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path

from traffic import metres_between

RULES = json.loads((Path(__file__).parent / "data" / "place-rules.json").read_text(encoding="utf-8"))
FILLER = set(RULES["filler"].split())
STREET, NOT_FOOD, NOT_SIGHT = (re.compile(RULES[k]) for k in ("street", "not_food", "not_sight"))
KIND_OK = {cat: re.compile(words) for cat, words in RULES["kinds"].items()}
NOT_THEIRS = re.compile(r"//(?:[\w-]+\.)*(?:%s)\.\w+(?:[/?:]|$)" % "|".join(RULES["not_their_site"].split()), re.I)
EAT = ("food", "cafe", "drinks")

MUSEUM = re.compile(r"muze|museum|galer|galler|colecti|memorial|expo|\bart[ae]?\b|pinacote")
GAMBLING = re.compile(r"\bslots?\b|\blas vegas\b|\b(?:superbet|maxbet|betano|admiral|casa pariurilor|pariuri)\b|^(?!.*\b(?:board|video)).*\bgames\b")


@lru_cache(60000)
def plain(text):
    return "".join(c for c in unicodedata.normalize("NFKD", text.lower()) if not unicodedata.combining(c))


@lru_cache(60000)
def words(name):
    found = frozenset(re.findall(r"\w+", re.sub(r"['’`]", "", plain(name))))
    return (found - FILLER) or found


def alike(a, b):
    x, y = words(a), words(b)
    total = sum(map(len, x | y))
    return sum(map(len, x & y)) / total if total else 0


def own_site(place):
    url = place["tags"].get("website", "")
    return url if url and not NOT_THEIRS.search(url if "//" in url else f"//{url}") else ""


class Area:
    CELL = 0.004

    def __init__(self, items):
        self.cells = defaultdict(list)
        for item in items:
            self.cells[self.cell(item["point"])].append(item)

    def cell(self, point):
        return round(point[0] / self.CELL), round(point[1] / self.CELL)

    def near(self, point, metres):
        a, b = self.cell(point)
        return [item for i in (-1, 0, 1) for j in (-1, 0, 1) for item in self.cells.get((a + i, b + j), ())
                if metres_between(point, item["point"]) <= metres]


def photos_around(lat, lon, radius, fetch):
    found, left, lock = {}, [45], threading.Lock()

    def ask(at, radius, depth):
        with lock:
            if left[0] <= 0:
                return []
            left[0] -= 1
        query = urllib.parse.urlencode({"action": "query", "list": "geosearch", "gscoord": f"{at[0]:.5f}|{at[1]:.5f}",
                                        "gsradius": int(radius), "gsnamespace": 6, "gslimit": 500, "format": "json"})
        for pause in (2, 6, 12, 0):
            try:
                files = fetch(f"https://commons.wikimedia.org/w/api.php?{query}", timeout=15)["query"]["geosearch"]
                break
            except Exception as exc:
                problem = exc
                time.sleep(pause)
        else:
            raise problem
        for f in files:
            if re.search(r"\.(jpe?g|webp)$", f["title"], re.I):
                title = re.sub(r"^File:|\.\w+$", "", f["title"])
                found[f["title"]] = {"file": f["title"], "name": title, "point": [f["lat"], f["lon"]]}
        if len(files) < 500 or depth > 4 or radius < 60:
            return []
        up = radius / 2 / 111320
        across = up / max(0.2, abs(metres_between(at, [at[0], at[1] + 1]) / 111320))
        return [([at[0] + dy * up, at[1] + dx * across], radius * 0.72, depth + 1) for dy in (1, -1) for dx in (1, -1)]

    with ThreadPoolExecutor(1) as pool:
        waiting = [([lat, lon], radius, 0)]
        while waiting:
            waiting = [part for parts in pool.map(lambda job: ask(*job), waiting) for part in parts]
    return Area(found.values())


def photo_of(place, photos):
    mine = words(place["name"])
    letters = sum(map(len, mine))
    if letters < 4 or mine <= FILLER:
        return None
    eat, best = place["cat"] in EAT, (0, 0, None)
    for photo in photos.near(place["point"], 60 if eat else 400 if place["cat"] == "parks" else 200):
        title = frozenset(re.findall(r"\w+", plain(photo["name"])))
        share = sum(map(len, mine & title)) / letters
        if share >= 0.65 and (not eat or len(mine & title) > 1 or title & {"restaurant", "cafe", "bar", "pub", "hotel", "bistro"}):
            best = max(best, (share, -metres_between(place["point"], photo["point"]), photo["file"]))
    return best[2]


def opinion(place, others):
    near = others.near(place["point"], 250) if others else []
    scored = [(alike(place["name"], o["name"]), o["sure"], o) for o in near]
    return max((s for s in scored if s[0] >= 0.6), key=lambda s: s[:2], default=(0, 0, None))[2]


def is_genuine(place, other, site_works=False):
    tags, cat, name = place["tags"], place["cat"], plain(place["name"])
    if other and other["closed"]:
        return False
    if tags.get("wikidata") or tags.get("wikipedia"):
        return True
    if len(name) < 2 or name.isdigit() or place["kind"] == "Banquet hall":
        return False
    if STREET.search(name) and (cat != "food" or re.search(r"\d", name)):
        return False
    if cat in EAT and GAMBLING.search(name):
        return False
    mapped = place["id"][0] not in "to" or place.get("osm")
    if (not mapped or place["kind"] == "Attraction") and (NOT_FOOD if cat in EAT else NOT_SIGHT).search(name):
        return False
    if place["kind"] in ("Memorial", "Artwork"):
        return bool(place.get("photo") or own_site(place))
    if mapped:
        return True
    backed = other and KIND_OK[cat].search(other["kind"] or "-")
    if cat in EAT:
        if other and not backed and other["sure"] >= 0.5:
            return False
        listed = tags.get("opening_hours") and (tags.get("phone") or own_site(place))
        return bool(backed and other["sure"] >= 0.4 or listed or site_works)
    return bool(place.get("photo") or cat == "museums" and MUSEUM.search(name) and own_site(place) and (backed and other["sure"] >= 0.5 or tags.get("opening_hours")))


FAMILIES = [(re.compile(r"church|cathedral|monastery|synagogue|mosque|worship|basilica"), 90), (re.compile(r"museum"), 80), (re.compile(r"garden"), 400),
            (re.compile(r"\bpark\b"), 260), (re.compile(r"statue|monument|memorial|historic site|attraction|artwork"), 35), (re.compile(r"theatre|opera"), 80)]


def family(place):
    return next(((n, reach) for n, (kinds, reach) in enumerate(FAMILIES) if kinds.search(place["kind"].lower())), (None, 0))


def one_of_each(places):
    english = {id(p) for p in places if p["cat"] not in EAT and p["id"][0] == "o" and p["tags"].get("wikipedia")}
    local = Area([p for p in places if p["cat"] not in EAT and id(p) not in english])
    kept = []
    for place in places:
        if id(place) in english:
            group, reach = family(place)
            twins = [p for p in local.near(place["point"], reach) if family(p)[0] == group] if reach else []
            if twins:
                twin = min(twins, key=lambda p: (-alike(p["name"], place["name"]), metres_between(p["point"], place["point"])))
                twin["photo"] = twin.get("photo") or place.get("photo")
                if not twin["tags"].get("wikidata"):
                    twin["tags"].setdefault("wikipedia", place["tags"]["wikipedia"])
                continue
        kept.append(place)
    return kept


def check(places, others=None, works=lambda url: False):
    kept = []
    for place in places:
        other = opinion(place, others)
        if other and (place["cat"] not in KIND_OK or KIND_OK[place["cat"]].search(other["kind"] or "-")):
            if other["website"] and not own_site(place):
                place["tags"]["website"] = other["website"]
            if other["phone"]:
                place["tags"].setdefault("phone", other["phone"])
            if place["kind"] == "Attraction" and place["cat"] == "sights" and other["kind"]:
                place["kind"] = other["kind"].replace("_", " ").capitalize()
        if is_genuine(place, other, works(own_site(place))):
            kept.append(place)
    return kept
