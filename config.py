import json
import os
import threading
from pathlib import Path

BASE_DIR = Path(__file__).parent


ON_VERCEL = bool(os.environ.get("VERCEL"))
CACHE_DIR = Path("/tmp/flowfind") if ON_VERCEL else BASE_DIR / "cache"


def keep(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    draft = path.with_name(f"{path.name}.{threading.get_ident()}.tmp")
    draft.write_text(text, encoding="utf-8")
    try:
        draft.replace(path)
    except PermissionError:
        draft.unlink(missing_ok=True)

def load_env_file(path):
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip())


load_env_file(BASE_DIR / ".env")

TOMTOM_API_KEY = os.environ.get("TOMTOM_API_KEY", "")

CACHE_SECONDS = 120

TOWN = {
    "name": "Cluj-Napoca",
    "country": "Romania",
    "latitude": 46.7712,
    "longitude": 23.6236,
    "population": 286_000,
    "area_km2": 179.5,
    "elevation_m": 340,
    "timezone": "Europe/Bucharest",
    "founded": 1213,
    "description": (
        "A mid-sized town with a historic centre, a university district "
        "and a growing ring of residential neighbourhoods."
    ),
}

FEATURES = [
    {"id": "traffic", "name": "Traffic", "ready": True,
     "blurb": "Live speeds and congestion on every road."},
    {"id": "routes", "name": "Routes", "ready": True,
     "blurb": "Every way to get there: by car with live traffic, taxi, train, bus, coach, plane, bike or on foot."},
    {"id": "explore", "name": "Explore", "ready": True,
     "blurb": "Restaurants, cafés and things to do near you."},
]

REFRESH_SECONDS = 10

ROADS = json.loads((BASE_DIR / "data" / "roads.json").read_text())
