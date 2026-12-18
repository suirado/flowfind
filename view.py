import hashlib
import json
import math
import re
import threading
import time
import urllib.parse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from config import CACHE_DIR, keep
import overture
from genuine import RULES, alike, is_genuine, own_site
from traffic import metres_between

COLUMNS, ROWS = 12, 8
SHARE = {"food": 5, "cafe": 2, "drinks": 2, "sights": 3, "museums": 2, "parks": 1}
ENOUGH = 400
WIDE_M = 5000
MAX_TILES = 300
SQUARE = 0.1
SIGHTS = CACHE_DIR / "sights"
_views, _lock, _wikipedia = {}, threading.Lock(), threading.Lock()


def inside(box, point):
    return box[0] <= point[0] <= box[2] and box[1] <= point[1] <= box[3]


def is_wide(box):
    south, west, north, east = box
    return max(metres_between([south, west], [north, west]), metres_between([south, west], [south, east])) / 2 > WIDE_M


def as_place(o):
    kind = RULES["from_overture"].get(o["kind"])
    if not kind or o["closed"] or o["sure"] < 0.8 or not (o["website"] or o["phone"]):
        return None
    tags = {k: o[k] for k in ("website", "phone") if o[k]}
    place = {"id": "o" + hashlib.md5(f"{o['name']}{o['point']}".encode()).hexdigest()[:12], "name": o["name"],
             "cat": kind[0], "kind": kind[1], "point": o["point"], "address": "", "tags": tags}
    return place if is_genuine(place, o) else None


def look(box, fetch):
    with _lock:
        if box in _views:
            return _views[box]
        view = _views[box] = {"places": [], "read": False, "done": False}
        if len(_views) > 12:
            _views.pop(next(iter(_views)))

    def read():
        try:
            name, tiles = overture.tiles_in(*box)
            step = math.ceil(math.sqrt(len(tiles) / MAX_TILES))
            tiles = [t for t in tiles if t[0] % step == 0 and t[1] % step == 0]
            tiles.sort(key=lambda t: hashlib.md5(str(t).encode()).digest())
            with ThreadPoolExecutor(16) as pool:
                for job in as_completed([pool.submit(overture.tile_places, name, *t) for t in tiles]):
                    if not job.exception():
                        view["places"] += [p for p in map(as_place, job.result()) if p and inside(box, p["point"])]
        except Exception as exc:
            print(f"View {box}: {exc!r}", flush=True)
        view["read"] = True

    def read_sights():
        try:
            for place in from_wikipedia(box, fetch):
                if inside(box, place["point"]):
                    view["places"].append(place)
        except Exception as exc:
            print(f"Sights {box}: {exc!r}", flush=True)
        reader.join()
        view["done"] = True
    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    threading.Thread(target=read_sights, daemon=True).start()
    return view


def from_wikipedia(box, fetch):
    squares = [(row, column) for row in range(math.floor(box[0] / SQUARE), math.floor(box[2] / SQUARE) + 1)
               for column in range(math.floor(box[1] / SQUARE), math.floor(box[3] / SQUARE) + 1)]
    centre = (box[0] + box[2]) / 2 / SQUARE - 0.5, (box[1] + box[3]) / 2 / SQUARE - 0.5
    for square in sorted(squares, key=lambda s: math.dist(s, centre)):
        kept = SIGHTS / "{}_{}.json".format(*square)
        with _wikipedia:
            if not kept.exists() or time.time() - kept.stat().st_mtime > 30 * 86400:
                try:
                    found = square_sights(*square, fetch)
                except Exception as exc:
                    print(f"Sights {square}: {exc!r}", flush=True)
                    continue
                keep(kept, json.dumps(found, ensure_ascii=False))
        yield from json.loads(kept.read_text(encoding="utf-8"))


def square_sights(row, column, fetch):
    corner, places = (row * SQUARE, column * SQUARE), []
    middle = (corner[0] + SQUARE / 2, corner[1] + SQUARE / 2)
    radius = math.ceil(metres_between(list(corner), list(middle)) / 1000)
    for offset in (0, 50):
        query = urllib.parse.urlencode({
            "action": "query", "format": "json", "generator": "search", "gsrsearch": f"nearcoord:{radius}km,{middle[0]:.4f},{middle[1]:.4f}",
            "gsrsort": "incoming_links_desc", "gsrlimit": 50, "gsroffset": offset, "prop": "pageimages|description|coordinates",
            "piprop": "thumbnail", "pithumbsize": 480, "pilimit": 50, "colimit": 50})
        time.sleep(1)
        for pause in (5, 15, 0):
            try:
                pages = fetch(f"https://en.wikipedia.org/w/api.php?{query}", timeout=15).get("query", {}).get("pages", {})
                break
            except Exception:
                if not pause:
                    raise
                time.sleep(pause)
        for page in sorted(pages.values(), key=lambda p: p["index"]):
            about, spot = page.get("description", ""), (page.get("coordinates") or [None])[0]
            found = next(((cat, m.group()) for cat, words in RULES["wiki_kinds"] for m in [re.search(rf"\b(?:{words})\b", about, re.I)] if m), None)
            if not found or not spot or re.search(RULES["wiki_not"], f"{page['title']} {about}", re.I):
                continue
            if corner[0] <= spot["lat"] < corner[0] + SQUARE and corner[1] <= spot["lon"] < corner[1] + SQUARE:
                places.append({"id": f"o{page['pageid']}", "name": re.sub(r" \(.+\)$|, \w+$", "", page["title"]), "cat": found[0],
                               "kind": found[1].capitalize(), "point": [spot["lat"], spot["lon"]], "address": "", "rank": page["index"] + offset,
                               "tags": {"wikipedia": f"en:{page['title']}"}, "photo": page.get("thumbnail", {}).get("source")})
        if len(pages) < 50:
            break
    return places


def spread(box, known, extra, keep_known):
    south, west, north, east = box
    kept, shares = defaultdict(list), Counter()
    ranked = [(p, True) for p in known] + [(p, False) for p in sorted(
        extra, key=lambda p: (p.get("rank", 999), not own_site(p), p["id"]))]
    for times in (1, 2, 4):
        left = []
        for place, sure in ranked:
            part = (int((place["point"][0] - south) / (north - south) * ROWS), int((place["point"][1] - west) / (east - west) * COLUMNS))
            share, must = (part, place["cat"]), sure and keep_known
            if not must:
                if not inside(box, place["point"]) or any(
                        alike(place["name"], k["name"]) >= 0.6 and metres_between(place["point"], k["point"]) < 200 for k in kept[part]):
                    continue
                if shares[share] >= SHARE[place["cat"]] * times:
                    left.append((place, sure))
                    continue
            shares[share] += 1
            kept[part].append(place)
        ranked = left
        if sum(map(len, kept.values())) >= ENOUGH:
            break
    return [place for places in kept.values() for place in places]
