import time
from datetime import datetime, timezone

import tilecache
import tomtom
from flask import Flask, Response, abort, jsonify, render_template, request

from config import CACHE_SECONDS, FEATURES, REFRESH_SECONDS, TOMTOM_API_KEY
from town import get_place_info, get_town_info
from traffic import get_traffic
from search import search_places
from airquality import get_air
from weather import get_weather
import nearby
import transit
from clock import zone_name
from routes import area_ahead, leave_times, plan_routes
from explore import GOOGLE_KEY, RADIUS_M, area_photos, ask, first_look, known_place, more_places, place_details

app = Flask(__name__)


@app.route("/")
def home():
    return render_template(
        "index.html",
        town=get_town_info(),
        refresh=REFRESH_SECONDS,
        live=bool(TOMTOM_API_KEY),
        features=FEATURES,
    )


@app.route("/about")
def about():
    return render_template("about.html", town=get_town_info(), live=bool(TOMTOM_API_KEY),
                           features=FEATURES)


def location_from_query():
    try:
        lat = float(request.args["lat"])
        lon = float(request.args["lon"])
    except (KeyError, ValueError):
        return None, None
    if not (-85 <= lat <= 85 and -180 <= lon <= 180):
        return None, None
    return lat, lon


def box_from_query():
    try:
        south, west, north, east = (round(float(v), 3) for v in request.args["box"].split(","))
    except (KeyError, ValueError):
        return None
    return (south, west, north, east) if -85 < south < north < 85 and -180 <= west < east <= 180 and east - west < 2 and north - south < 2 else None


@app.route("/api/traffic")
def api_traffic():
    lat, lon = location_from_query()
    if lat is not None:
        tilecache.prefetch_area(lat, lon)
    return jsonify(get_traffic(lat, lon))


@app.route("/api/place")
def api_place():
    lat, lon = location_from_query()
    if lat is None:
        abort(400)
    return jsonify(get_place_info(lat, lon))


@app.route("/api/search")
def api_search():
    lat, lon = location_from_query()
    try:
        results = search_places(request.args.get("q", ""), (lat, lon) if lat is not None else None)
    except Exception:
        return jsonify({"error": "Search is unavailable right now.", "results": []}), 502
    return jsonify({"results": results})


@app.route("/api/weather")
def api_weather():
    lat, lon = location_from_query()
    if lat is None:
        abort(400)
    try:
        return jsonify(get_weather(lat, lon))
    except Exception:
        return jsonify({"error": "Weather is unavailable right now."}), 502


def to_point(text):
    lat, lon = (float(v) for v in text.split(","))
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError
    return [lat, lon]


@app.route("/api/zone")
def api_zone():
    lat, lon = location_from_query()
    return jsonify({"tz": zone_name((lat, lon)) if lat is not None else ""})


@app.route("/api/transit")
def api_transit():
    try:
        start, end = ([float(x) for x in request.args[name].split(",")] for name in ("from", "to"))
        (lat1, lon1), (lat2, lon2) = start, end
        if not all(abs(x) <= 85 for x in (lat1, lat2)) or not all(abs(x) <= 180 for x in (lon1, lon2)):
            raise ValueError
        when = later_start() or datetime.now(timezone.utc)
    except (KeyError, ValueError):
        return jsonify({"error": "Choose a start, a destination and a time."}), 400
    if transit.km_apart(start, end) < 0.1:
        return jsonify({"error": "You are already there."}), 400
    return jsonify(transit.ways(start, end, when))


@app.route("/api/nearby")
def api_nearby():
    lat, lon = location_from_query()
    if lat is None or not TOMTOM_API_KEY:
        return jsonify({"stops": []})
    return jsonify({"stops": nearby.around(lat, lon)})


def later_start():
    at = request.args.get("at")
    when = transit.moment(at) if at else None
    if when and when.tzinfo is None:
        raise ValueError
    return when if when and when > datetime.now(timezone.utc) else None


@app.route("/api/ahead")
def api_ahead():
    lat, lon = location_from_query()
    if lat is None or not TOMTOM_API_KEY:
        return jsonify({"times": []})
    try:
        return jsonify(area_ahead(lat, lon))
    except Exception:
        return jsonify({"times": []})


@app.route("/api/route/leave")
def route_leave():
    try:
        start, end = to_point(request.args["from"]), to_point(request.args["to"])
        return jsonify({"times": leave_times(start, end, int(request.args.get("n", 0)), later_start())})
    except Exception as exc:
        print(f"Departure forecast failed: {type(exc).__name__}", flush=True)
        return jsonify({"error": "No forecast right now.", "times": []}), 502


@app.route("/api/route")
def route():
    if not TOMTOM_API_KEY:
        return jsonify({"error": "Routes need a TomTom key."}), 503
    try:
        start, end = to_point(request.args["from"]), to_point(request.args["to"])
        leave = later_start()
    except (KeyError, ValueError):
        return jsonify({"error": "Choose a start and a destination."}), 400
    try:
        return jsonify(plan_routes(start, end, leave))
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 404
    except Exception:
        return jsonify({"error": "Routes are unavailable right now. Try again in a minute."}), 502


@app.route("/api/explore/places")
def explore_places():
    lat, lon = location_from_query()
    if lat is None:
        abort(400)
    try:
        box = box_from_query()
        if request.args.get("first") and box:
            places, more = first_look(lat, lon, box), True
        else:
            have = request.args.get("have", type=int)
            places, more = more_places(lat, lon, box, have or 0, 0 if have is None else 20)
        return jsonify({"places": places, "radius": RADIUS_M, "reviews": bool(GOOGLE_KEY), "tz": zone_name((lat, lon)),
                        "more": more})
    except Exception as exc:
        print(f"Explore failed: {exc!r}", flush=True)
        return jsonify({"error": "Places are unavailable right now. Try again in a minute."}), 502


@app.route("/api/explore/photos")
def explore_photos():
    lat, lon = location_from_query()
    if lat is None:
        abort(400)
    return jsonify(area_photos(lat, lon, box_from_query()))


@app.route("/api/explore/place")
def explore_place():
    lat, lon = location_from_query()
    if lat is None:
        abort(400)
    place = known_place(request.args.get("id"), lat, lon)
    if not place:
        return jsonify({"error": "That place isn't in this area any more."}), 404
    return jsonify(place_details(place))


@app.route("/api/explore/ask")
def explore_ask():
    lat, lon = location_from_query()
    query = request.args.get("q", "").strip()[:200]
    if lat is None or not query:
        abort(400)
    if request.args.get("quick"):
        return jsonify(ask(query, lat, lon, quick=True, box=box_from_query()))
    try:
        weather = get_weather(lat, lon)
    except Exception:
        weather = None
    try:
        return jsonify(ask(query, lat, lon, weather, box=box_from_query()))
    except Exception:
        return jsonify({"error": "Search is unavailable right now. Try again in a minute."}), 502


@app.route("/api/air")
def api_air():
    lat, lon = location_from_query()
    if lat is None:
        abort(400)
    try:
        return jsonify(get_air(lat, lon))
    except Exception:
        return jsonify({"error": "Air quality is unavailable right now."}), 502


@app.route("/tiles/relief/<int:z>/<int:x>/<int:y>.png")
def relief_tile(z, x, y):
    if z > tilecache.RELIEF_MAX_ZOOM:
        abort(404)
    try:
        tile = tilecache.relief_tile(z, x, y)
    except Exception:
        abort(502)
    return Response(tile, mimetype="image/png",
                    headers={"Cache-Control": "public, max-age=2592000, s-maxage=2592000, immutable"})


@app.route("/tiles/flow/<int:z>/<int:x>/<int:y>.pbf")
def traffic_tile(z, x, y):
    if not TOMTOM_API_KEY:
        abort(404)
    try:
        tile = tomtom.flow_tile(z, x, y)
    except Exception:
        abort(502)
    return Response(tile, mimetype="application/x-protobuf",
                    headers={"Cache-Control": f"max-age={CACHE_SECONDS}, s-maxage={CACHE_SECONDS}"})


if __name__ == "__main__":
    tilecache.trim_cache()
    tilecache.prefetch_globe()
    app.run(debug=True, threaded=True)
