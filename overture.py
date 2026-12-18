import gzip
import json
import math
import struct
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPException
from functools import lru_cache
from pathlib import Path

from config import CACHE_DIR, keep
from flowstats import packed_ints, read_fields, read_value, read_varint, zigzag

CATALOG = "https://stac.overturemaps.org/catalog.json"
FILE = "https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/{}/places.pmtiles"
CACHE = CACHE_DIR / "overture"
ZOOM = 14


def fetch(url, start=None, size=0, timeout=12):
    headers = {"User-Agent": "FlowFind/0.1 (local traffic map)"}
    if start is not None:
        headers["Range"] = f"bytes={start}-{start + size - 1}"
    for last in (False, True):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=timeout) as response:
                return response.read()
        except (OSError, HTTPException):
            if last:
                raise


@lru_cache(2)
def release(day):
    return json.loads(fetch(CATALOG))["latest"]


def directory(packed):
    data = gzip.decompress(packed)
    count, i = read_varint(data, 0)
    columns = []
    for _ in range(4):
        column = []
        for _ in range(count):
            value, i = read_varint(data, i)
            column.append(value)
        columns.append(column)
    entries, tile = [], 0
    for step, run, size, offset in zip(*columns):
        tile += step
        entries.append((tile, run, size, entries[-1][3] + entries[-1][2] if offset == 0 and entries else offset - 1))
    return entries


@lru_cache(400)
def leaf(url, start, size):
    return directory(fetch(url, start, size))


@lru_cache(2)
def header(url):
    head = fetch(url, 0, 16384)
    root, root_size, _, _, leaves, _, tiles = struct.unpack("<7Q", head[8:64])
    return directory(head[root:root + root_size]), leaves, tiles


def tile_id(z, x, y):
    found, side = ((1 << 2 * z) - 1) // 3, 1 << z - 1
    while side:
        rx, ry = int(bool(x & side)), int(bool(y & side))
        found += side * side * (3 * rx ^ ry)
        if not ry:
            if rx:
                x, y = (1 << z) - 1 - x, (1 << z) - 1 - y
            x, y = y, x
        side >>= 1
    return found


def read_tile(url, x, y):
    entries, leaves, tiles = header(url)
    wanted = tile_id(ZOOM, x, y)
    for _ in range(4):
        entry = next((e for e in reversed(entries) if e[0] <= wanted), None)
        if not entry:
            return b""
        first, run, size, offset = entry
        if run:
            return gzip.decompress(fetch(url, tiles + offset, size)) if wanted < first + run else b""
        entries = leaf(url, leaves + offset, size)
    return b""


def places_in(data, x, y):
    for number, layer in read_fields(data):
        if number != 3:
            continue
        fields = list(read_fields(layer))
        keys = [v.decode() for n, v in fields if n == 3]
        values = [v for n, v in fields if n == 4]
        extent = next((v for n, v in fields if n == 5), 4096)
        for n, feature in fields:
            if n != 2:
                continue
            parts = dict(read_fields(feature))
            pairs = packed_ints(parts[2])
            about = {keys[k]: read_value(values[v]) for k, v in zip(pairs[::2], pairs[1::2])}
            _, px, py = packed_ints(parts[4])[:3]
            lon = (x + zigzag(px) / extent) / 2 ** ZOOM * 360 - 180
            lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + zigzag(py) / extent) / 2 ** ZOOM))))
            if about.get("@name"):
                yield {"name": about["@name"], "point": [round(lat, 6), round(lon, 6)],
                       "sure": round(about.get("confidence") or 0, 2), "kind": about.get("basic_category") or "",
                       "closed": "closed" in (about.get("operating_status") or ""),
                       "website": (json.loads(about.get("websites") or "[]") or [""])[0],
                       "phone": (json.loads(about.get("phones") or "[]") or [""])[0]}


def tile_places(name, x, y):
    kept = CACHE / name / f"{x}_{y}.json"
    if kept.exists():
        return json.loads(kept.read_text(encoding="utf-8"))
    places = list(places_in(read_tile(FILE.format(name), x, y), x, y))
    keep(kept, json.dumps(places, ensure_ascii=False))
    return places


def tiles_in(south, west, north, east):
    name = release(time.strftime("%Y-%m-%d"))

    def tile(at_lat, at_lon):
        return (int((at_lon + 180) / 360 * 2 ** ZOOM),
                int((1 - math.asinh(math.tan(math.radians(at_lat))) / math.pi) / 2 * 2 ** ZOOM))
    (x1, y1), (x2, y2) = tile(north, west), tile(south, east)
    header(FILE.format(name))
    return name, [(x, y) for x in range(x1, x2 + 1) for y in range(y1, y2 + 1)]


def around(lat, lon, radius_m):
    up = radius_m / 111320
    across = up / max(0.2, math.cos(math.radians(lat)))
    name, wanted = tiles_in(lat - up, lon - across, lat + up, lon + across)
    with ThreadPoolExecutor(16) as pool:
        tiles = pool.map(lambda at: tile_places(name, *at), wanted)
        return [place for places in tiles for place in places]
