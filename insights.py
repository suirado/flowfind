import math

LEVEL_SPEED = {"free": 0.95, "moderate": 0.65, "heavy": 0.4, "jammed": 0.15}

CARS_PER_KM = {"major": 50, "moderate": 30, "minor": 15, "unknown": 15}


def sparkline(points, width=100, height=28, low=None, high=None):
    if not points:
        return {"line": ""}
    if len(points) == 1:
        points = points * 2
    low = min(points) if low is None else low
    high = max(points) if high is None else high
    span = (high - low) or 1
    xy = [(n / (len(points) - 1) * width, height - 2 - (p - low) / span * (height - 4))
          for n, p in enumerate(points)]
    d = f"M{xy[0][0]:.2f},{xy[0][1]:.2f}"
    for n, ((x0, y0), (x1, y1)) in enumerate(zip(xy, xy[1:])):
        before, after = xy[max(n - 1, 0)][1], xy[min(n + 2, len(xy) - 1)][1]
        bend = [min(max(y, min(y0, y1)), max(y0, y1)) for y in (y0 + (y1 - before) / 6, y1 - (after - y0) / 6)]
        third = (x1 - x0) / 3
        d += f" C{x0 + third:.2f},{bend[0]:.2f} {x1 - third:.2f},{bend[1]:.2f} {x1:.2f},{y1:.2f}"
    return {"line": d}


def speed_index(km, flow_percent=None):
    if flow_percent is not None:
        return flow_percent
    total = sum(km.values()) or 1
    return round(sum(LEVEL_SPEED[level] * value for level, value in km.items()) / total * 100)


def speed_words(index):
    if index >= 85:
        return "Close to normal speed"
    if index >= 70:
        return "A little slower than usual"
    if index >= 55:
        return "Noticeably slower than usual"
    return "Much slower than usual"


def typical_load(hour):
    def bump(centre, width, height):
        return height * math.exp(-((hour - centre) / width) ** 2)
    return min(1.0, 0.08 + bump(8, 1.3, 0.75) + bump(13, 2.5, 0.3) + bump(17.5, 1.7, 0.9))


def next_rush(now):
    hour = now.hour + now.minute / 60
    peaks = [(7, 9.5, "Morning rush"), (16, 19, "Evening rush")]
    for start, end, name in peaks:
        if start <= hour < end:
            left = round((end - hour) * 60)
            return f"{name} now, easing in {duration(left)}"
        if hour < start:
            return f"{name} in {duration(round((start - hour) * 60))}"
    return f"Quiet now. Morning rush in {duration(round((24 - hour + 7) * 60))}"


def duration(minutes):
    hours, rest = divmod(minutes, 60)
    if not hours:
        return f"{rest} min"
    return f"{hours} h {rest} min" if rest else f"{hours} h"


def day_rhythm(now):
    points = [round(typical_load(n / 2), 3) for n in range(49)]
    at = (now.hour * 60 + now.minute) / 1440
    chart = sparkline(points, low=0, high=1)
    load_now = typical_load(now.hour + now.minute / 60)
    return {"now": round(at * 100, 2), "now_y": round(28 - 2 - load_now * 24, 1),
            "text": next_rush(now), **chart}


def queues(incidents):
    jams = [i for i in incidents if i["kind"] == "jam"]
    metres = sum(i.get("length_m", 0) for i in jams)
    cars = sum(i.get("length_m", 0) / 1000 * CARS_PER_KM.get(i["severity"], 15) for i in jams)
    cars = round(cars / 5) * 5 if cars >= 10 else round(cars)
    return {"km": round(metres / 1000, 1), "cars": cars,
            "text": f"rough guess, {metres / 1000:.1f} km of jams" if cars else "No jams reported"}


def closures(incidents):
    closed = [i for i in incidents if i["kind"] == "closure"]
    metres = sum(i.get("length_m", 0) for i in closed)
    return {"count": len(closed),
            "text": f"{metres / 1000:.1f} km shut" if metres >= 100 else ("None now" if not closed else "Short stretches")}


def typical_wait(incidents):
    waits = sorted(i["delay_min"] for i in incidents if i["delay_min"] > 0)
    if not waits:
        return {"minutes": 0, "text": "No hold-ups"}
    return {"minutes": waits[len(waits) // 2], "text": f"worst {waits[-1]} min"}


def build(area, km, incidents, now, flow_percent=None):
    index = speed_index(km, flow_percent)
    return {
        "speed": {"index": index, "text": speed_words(index)},
        "rhythm": day_rhythm(now),
        "queues": queues(incidents),
        "closures": closures(incidents),
        "wait": typical_wait(incidents),
    }
