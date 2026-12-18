import base64
import json
import queue
import re
import struct
import threading
import time
import urllib.request
from concurrent.futures import Future, ThreadPoolExecutor

AGENT = "FlowFind/0.1 (local traffic map)"
MIN_WIDTH, MIN_HEIGHT = 560, 320
SHAPE = (0.95, 2.5)
HEAD = 160_000
DULL = re.compile(r"team|echipa|staff|chef|portrait|meniu|menu|poster|afis|flyer|banner|promo|ofert|offer|event|eveniment|concert|covid|reducer|discount|"
                  r"voucher|gift|card|harta|\bmap|screenshot|captur|text|quote|certificat|diplom|award|partner|client|sponsor|anpc|sol\b|qr|app-?store|google-?play", re.I)
GOOD = re.compile(r"interior|exterior|terasa|terrace|restaurant|locati|salon|sala|local|bar|cafe|food|dish|mancare|pizza|burger|preparat|hero|cover|slide|header|home", re.I)


def size_of(data):
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return *struct.unpack(">II", data[16:24]), "png-flat" if data[25] in (3, 4, 6) else "png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        if data[12:16] == b"VP8 ":
            width, height = struct.unpack("<HH", data[26:30])
            return width & 0x3FFF, height & 0x3FFF, "webp"
        if data[12:16] == b"VP8L":
            bits = int.from_bytes(data[21:25], "little")
            return (bits & 0x3FFF) + 1, (bits >> 14 & 0x3FFF) + 1, "png-flat"
        return int.from_bytes(data[24:27], "little") + 1, int.from_bytes(data[27:30], "little") + 1, "png-flat" if data[20] & 16 else "webp"
    if data[4:8] == b"ftyp":
        at = data.find(b"ispe")
        return (*struct.unpack(">II", data[at + 8:at + 16]), "avif") if at > 0 else None
    if data[:2] != b"\xff\xd8":
        return None
    at = 2
    while at + 9 < len(data):
        if data[at] != 0xFF:
            at += 1
            continue
        mark = data[at + 1]
        if 0xC0 <= mark <= 0xCF and mark not in (0xC4, 0xC8, 0xCC):
            height, width = struct.unpack(">HH", data[at + 5:at + 9])
            return width, height, "jpeg"
        at += 1 if mark == 0xFF else 2 if 0xD0 <= mark <= 0xD8 or mark == 1 else 2 + struct.unpack(">H", data[at + 2:at + 4])[0]
    return None


DETAIL = {"jpeg": 0.45, "webp": 0.22, "png": 4.0}


def presentable(url):
    request = urllib.request.Request(url, headers={"User-Agent": AGENT, "Accept": "image/*"})
    with urllib.request.urlopen(request, timeout=6) as response:
        data = response.read(HEAD)
        total = int(response.headers.get("Content-Length") or len(data))
    found = size_of(data)
    if not found or found[2] not in DETAIL:
        return 0
    width, height, kind = found
    if width < MIN_WIDTH or height < MIN_HEIGHT or not SHAPE[0] <= width / height <= SHAPE[1]:
        return 0
    if total * 8 / (width * height) < DETAIL[kind]:
        return 0
    return 1 + min(1, width / 1600) + (0.5 if 1.25 <= width / height <= 2 else 0)


def best_of(urls, most=7, keep=2):
    good = []
    named = sorted(dict.fromkeys(urls), key=lambda url: -bool(GOOD.search(url.rsplit("/", 1)[-1])))
    for url in [u for u in named if not DULL.search(u.rsplit("/", 1)[-1])][:most]:
        try:
            score = presentable(url)
        except Exception:
            continue
        if score:
            good.append((score + 0.6 * bool(GOOD.search(url.rsplit("/", 1)[-1])) + 0.3 * (url == urls[0]), url))
        if len(good) >= 4:
            break
    return [url for _, url in sorted(good, key=lambda pair: -pair[0])[:keep]]


BATCH, WAIT_S, DAILY = 7, 1.2, 150
TOO_BIG = 3_000_000
RULES = """You choose the cover picture for places in a city guide. Each place has one or two numbered pictures from its own website.
For every place give the number of its best picture, or 0 if none is fit. Fit means a real, sharp, well-lit photo of the food or drinks served, the room, the terrace,
the building or the view. Not fit: adverts, prices, discounts or large text on the picture, logos, drawings, collages, stock backgrounds without food or a place,
very dark or blurry pictures, product cut-outs, equipment or vehicles for sale, portraits, staff, weddings and crowds."""
SCHEMA = {"type": "ARRAY", "items": {"type": "OBJECT", "properties": {"place": {"type": "INTEGER"}, "picture": {"type": "INTEGER"}}, "required": ["place", "picture"]}}
_queue, _used, _off = queue.Queue(), {}, [0.0]
_judges, _lock = [], threading.Lock()
unseen = set()


def download(url):
    request = urllib.request.Request(url, headers={"User-Agent": AGENT, "Accept": "image/*"})
    with urllib.request.urlopen(request, timeout=8) as response:
        data = response.read(TOO_BIG + 1)
    kind = (size_of(data) or (0, 0, ""))[2]
    return None if len(data) > TOO_BIG else {"inlineData": {"mimeType": f"image/{kind}", "data": base64.b64encode(data).decode()}}


def judge(batch, call):
    parts, numbers, count = [], {}, 0
    with ThreadPoolExecutor(8) as pool:
        jobs = [[(url, pool.submit(download, url)) for url in urls] for _, urls, _ in batch]
    for n, ((website, _, _), pictures) in enumerate(zip(batch, jobs), 1):
        parts.append({"text": f"Place {n}: {website}"})
        for url, job in pictures:
            if job.exception() or not job.result():
                continue
            count += 1
            numbers[count] = (n, url)
            parts += [{"text": f"Picture {count}:"}, job.result()]
    if not count:
        return {website: None for website, _, _ in batch}
    answer = call({"systemInstruction": {"parts": [{"text": RULES}]}, "contents": [{"role": "user", "parts": parts}],
                   "generationConfig": {"responseMimeType": "application/json", "responseSchema": SCHEMA, "temperature": 0, "maxOutputTokens": 800}},
                  timeout=30, budget=45)
    chosen = {website: None for website, _, _ in batch}
    for row in json.loads(answer["candidates"][0]["content"]["parts"][0]["text"]):
        place, url = numbers.get(row["picture"], (0, None))
        if 1 <= row["place"] <= len(batch):
            chosen[batch[row["place"] - 1][0]] = url if place == row["place"] else None
    return chosen


def judge_forever(call):
    while True:
        batch, until = [_queue.get()], time.time() + WAIT_S
        while len(batch) < BATCH and (left := until - time.time()) > 0:
            try:
                batch.append(_queue.get(timeout=left))
            except queue.Empty:
                break
        day, chosen = time.strftime("%j"), {}
        if time.time() > _off[0] and _used.get(day, 0) < DAILY:
            _used[day] = _used.get(day, 0) + 1
            try:
                chosen = judge(batch, call)
            except Exception as exc:
                print(f"Picture check skipped: {exc!r}", flush=True)
                _off[0] = time.time() + 120
        for website, urls, done in batch:
            if website not in chosen:
                unseen.add(website)
            done.set_result(chosen.get(website, urls[0]))


def pick(website, urls, call):
    if not urls or not call:
        return urls[0] if urls else None
    with _lock:
        while len(_judges) < 2:
            _judges.append(threading.Thread(target=judge_forever, args=(call,), daemon=True))
            _judges[-1].start()
    done = Future()
    _queue.put((website, urls, done))
    return done.result(timeout=120)
