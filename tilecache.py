import math
import threading
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import tomtom
from config import CACHE_DIR, TOMTOM_API_KEY

RELIEF_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
RELIEF_DIR = CACHE_DIR / "relief"
RELIEF_MAX_ZOOM = 11
CACHE_LIMIT_MB = 500

_pool = ThreadPoolExecutor(max_workers=8)
_recent_areas = set()
_lock = threading.Lock()


def relief_path(z, x, y):
    return RELIEF_DIR / str(z) / str(x) / f"{y}.png"


def relief_tile(z, x, y):
    path = relief_path(z, x, y)
    if path.exists():
        return path.read_bytes()
    url = RELIEF_URL.format(z=z, x=x, y=y)
    with urllib.request.urlopen(url, timeout=15) as response:
        data = response.read()
    save(path, data)
    return data


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".part")
    temp.write_bytes(data)
    temp.replace(path)


def tile_at(lat, lon, zoom):
    n = 2 ** zoom
    x = int((lon + 180) / 360 * n)
    lat_rad = math.radians(lat)
    y = int((1 - math.asinh(math.tan(lat_rad)) / math.pi) / 2 * n)
    return min(max(x, 0), n - 1), min(max(y, 0), n - 1)


def tiles_around(lat, lon, zoom, radius):
    cx, cy = tile_at(lat, lon, zoom)
    n = 2 ** zoom
    return [(zoom, (cx + dx) % n, cy + dy)
            for dx in range(-radius, radius + 1)
            for dy in range(-radius, radius + 1)
            if 0 <= cy + dy < n]


def quietly(fetch, *tile):
    try:
        fetch(*tile)
    except Exception:
        pass


def prefetch_area(lat, lon):
    area = (round(lat, 1), round(lon, 1))
    with _lock:
        if area in _recent_areas:
            return
        _recent_areas.add(area)
        if len(_recent_areas) > 200:
            _recent_areas.clear()

    for zoom, radius in ((6, 1), (8, 1), (10, 2), (11, 2)):
        for tile in tiles_around(lat, lon, zoom, radius):
            _pool.submit(quietly, relief_tile, *tile)

    if TOMTOM_API_KEY:
        for zoom, radius in ((13, 1), (14, 1)):
            for tile in tiles_around(lat, lon, zoom, radius):
                _pool.submit(quietly, tomtom.flow_tile, *tile)


def prefetch_globe(max_zoom=4):
    for zoom in range(max_zoom + 1):
        for x in range(2 ** zoom):
            for y in range(2 ** zoom):
                if not relief_path(zoom, x, y).exists():
                    _pool.submit(quietly, relief_tile, zoom, x, y)


def trim_cache():
    if not RELIEF_DIR.exists():
        return
    files = sorted(RELIEF_DIR.rglob("*.png"), key=lambda p: p.stat().st_mtime)
    total = sum(p.stat().st_size for p in files)
    limit = CACHE_LIMIT_MB * 1024 * 1024
    for path in files:
        if total <= limit:
            break
        total -= path.stat().st_size
        path.unlink(missing_ok=True)

