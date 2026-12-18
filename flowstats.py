import math
from concurrent.futures import ThreadPoolExecutor

import tilecache
import tomtom

ZOOM = 13
RADIUS = 1


def read_varint(data, i):
    shift = value = 0
    while True:
        byte = data[i]
        i += 1
        value |= (byte & 0x7F) << shift
        if byte < 0x80:
            return value, i
        shift += 7


def read_fields(data):
    i = 0
    while i < len(data):
        key, i = read_varint(data, i)
        number, wire = key >> 3, key & 7
        if wire == 0:
            value, i = read_varint(data, i)
        elif wire == 1:
            value, i = data[i:i + 8], i + 8
        elif wire == 2:
            size, i = read_varint(data, i)
            value, i = data[i:i + size], i + size
        elif wire == 5:
            value, i = data[i:i + 4], i + 4
        else:
            raise ValueError(f"unsupported protobuf wire type {wire}")
        yield number, value


def packed_ints(data):
    values, i = [], 0
    while i < len(data):
        value, i = read_varint(data, i)
        values.append(value)
    return values


def zigzag(n):
    return (n >> 1) ^ -(n & 1)


def read_value(data):
    import struct
    for number, value in read_fields(data):
        if number == 1:
            return value.decode("utf-8", "replace")
        if number == 2:
            return struct.unpack("<f", value)[0]
        if number == 3:
            return struct.unpack("<d", value)[0]
        if number in (4, 5):
            return value
        if number == 6:
            return zigzag(value)
        if number == 7:
            return bool(value)
    return None


def line_length(geometry):
    total, x, y, i = 0.0, 0, 0, 0
    while i < len(geometry):
        command, count = geometry[i] & 7, geometry[i] >> 3
        i += 1
        if command in (1, 2):
            for _ in range(count):
                dx, dy = zigzag(geometry[i]), zigzag(geometry[i + 1])
                i += 2
                if command == 2:
                    total += math.hypot(dx, dy)
                x, y = x + dx, y + dy
    return total


def road_segments(tile_bytes):
    for number, layer_bytes in read_fields(tile_bytes):
        if number != 3:
            continue
        keys, values, features, extent = [], [], [], 4096
        for field, value in read_fields(layer_bytes):
            if field == 2:
                features.append(value)
            elif field == 3:
                keys.append(value.decode())
            elif field == 4:
                values.append(read_value(value))
            elif field == 5:
                extent = value
        for feature in features:
            tags, geometry = [], []
            for field, value in read_fields(feature):
                if field == 2:
                    tags = packed_ints(value)
                elif field == 4:
                    geometry = packed_ints(value)
            props = {keys[tags[n]]: values[tags[n + 1]] for n in range(0, len(tags) - 1, 2)}
            yield props, line_length(geometry), extent


def level_name(ratio):
    if ratio >= 0.8:
        return "free"
    if ratio >= 0.55:
        return "moderate"
    if ratio >= 0.3:
        return "heavy"
    return "jammed"


def area_flow(lat, lon):
    tiles = tilecache.tiles_around(lat, lon, ZOOM, RADIUS)
    with ThreadPoolExecutor(max_workers=len(tiles)) as pool:
        tile_data = list(pool.map(lambda t: tomtom.flow_tile(*t), tiles))

    metres_per_tile = 40_075_016 * math.cos(math.radians(lat)) / 2 ** ZOOM
    km = {"free": 0.0, "moderate": 0.0, "heavy": 0.0, "jammed": 0.0}
    weighted = 0.0
    for data in tile_data:
        for props, length, extent in road_segments(data):
            level = 0.0 if props.get("road_closure") else props.get("traffic_level")
            if level is None or length == 0:
                continue
            length_km = length / extent * metres_per_tile / 1000
            km[level_name(level)] += length_km
            weighted += level * length_km

    total = sum(km.values())
    if total < 0.5:
        return None
    ratio = weighted / total
    slowed = total - km["free"]
    return {
        "flow_percent": round(ratio * 100),
        "overall": level_name(ratio),
        "km": {level: round(value, 1) for level, value in km.items()},
        "total_km": round(total),
        "slowed_km": round(slowed, 1),
        "slowed_percent": round(slowed / total * 100),
    }
