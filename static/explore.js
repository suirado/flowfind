const CATS = {
  all: { name: "All" },
  food: { name: "Food", color: "#f2a65a", icon: '<path d="M7 3v8M4.5 3v5a2.5 2.5 0 0 0 5 0V3M7 11v10M17 21V3c-2.2 1-3.5 3.5-3.5 7 0 1.5.8 2.5 2 2.5h1.5"/>' },
  cafe: { name: "Cafés", color: "#e0b48c", icon: '<path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM16 10h1.5a2.5 2.5 0 0 1 0 5H16M8 3.5c-.8 1 .8 2 0 3M12 3.5c-.8 1 .8 2 0 3"/>' },
  drinks: { name: "Drinks", color: "#b9a3ff", icon: '<path d="M5 4h14l-7 8zM12 12v7M8 20h8"/>' },
  sights: { name: "Sights", color: "#86bdff", icon: '<path d="M3 20h18M5 20V10M19 20V10M9 20v-6h6v6M2.5 10L12 4l9.5 6z"/>' },
  museums: { name: "Museums", color: "#f59ac0", icon: '<rect x="4" y="5" width="16" height="14" rx="1.5"/><path d="M4 15l4.5-4.5 4 4 2.5-2.5L20 17"/><circle cx="15.5" cy="9" r="1.4"/>' },
  parks: { name: "Parks", color: "#86d99a", icon: '<path d="M12 21v-6M12 15c-4 0-6.5-2.2-6.5-5.2A6.5 6.5 0 0 1 12 3a6.5 6.5 0 0 1 6.5 6.8C18.5 12.8 16 15 12 15zM9 18h6"/>' },
};

const GROUPS = {
  all: { name: "All" },
  eat: { name: "Eat", of: ["food"], words: "places to eat" },
  drink: { name: "Drink", of: ["cafe", "drinks"], words: "cafés and bars" },
  see: { name: "See", of: ["sights", "museums", "parks"], words: "things to see" },
};
const inGroup = (p, group) => group === "all" || GROUPS[group].of.includes(p.cat);
const KINDS = Object.keys(CATS).filter((k) => k !== "all");
const LIST_MAX = 120;
const PLACE_LAYERS = ["place-dot", "place-pin", "place-label"];

let exploring = false, loading = false, areaReady = Promise.resolve(), areaZone = "", askedAt = null;
let places = [], loadedAt = null, cat = "all", openOnly = false, picks = null, chosen = null, placesToken = 0;
const reviewsOn = { value: false };

function setExplore(on) {
  exploring = on;
  document.body.classList.toggle("mode-explore", on);
  document.querySelectorAll(".explore-ui").forEach((el) => (el.hidden = !on));
  if (!mapReady) return map.once("load", () => setExplore(exploring));

  setLayers("traffic", !on && shown.traffic !== false);
  setLayers("incident-", !on && shown.incidents !== false);
  addPlaceLayers();
  PLACE_LAYERS.forEach((id) => map.setLayoutProperty(id, "visibility", on ? "visible" : "none"));
  if (!on) return;
  showMoment();
  const c = map.getCenter();
  if (!loadedAt || (near(loadedAt, [c.lat, c.lng]) > NEW_TOWN_M && !tooFar())) loadPlaces();
  else { popPins(); checkArea(); }
}

let early = null, earlyTimer = 0;
const covers = (b, now) => overlapOf(now, b) > size(now) * 0.7 && size(b) < size(now) * 4;
function lookEarly() {
  if (exploring || tooFar()) return;
  const box = viewBox(), c = map.getCenter(), spot = [c.lat, c.lng];
  if (early && covers(early.box, box)) return;
  const mine = early = { box, spot, data: null };
  boxOf.set(spot, box);
  mine.ready = fetch(`/api/explore/places?${whereOf(spot)}&first=1`).then((r) => r.json()).then((data) => {
    if (data.places?.length) mine.data = data;
    else if (early === mine) early = null;
  }).catch(() => early === mine && (early = null));
}

function pinSvg(c, on) {
  const body = on ? c.color : "#16191c", ink = on ? "#101215" : c.color;
  const halo = on ? '<rect x="2" y="1" width="48" height="48" rx="17" fill="none" stroke="#4fe0c8" stroke-width="3"/>' : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="52" height="62" viewBox="0 0 52 62">
    <ellipse cx="26" cy="58" rx="8" ry="2.6" fill="rgba(0,0,0,.5)"/>
    ${halo}
    <path d="M19 45h14l-7 8.5z" fill="${body}" stroke="${c.color}" stroke-width="2.2" stroke-linejoin="round"/>
    <rect x="6" y="5" width="40" height="40" rx="13" fill="${body}" stroke="${c.color}" stroke-width="2.4"/>
    <path d="M19.5 44.2h13" stroke="${body}" stroke-width="3"/>
    <rect x="8.5" y="7.5" width="35" height="17" rx="10" fill="#fff" opacity="${on ? 0.16 : 0.05}"/>
    <g transform="translate(14 13) scale(1)" fill="none" stroke="${ink}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">${c.icon}</g>
  </svg>`;
}

function addPinImages() {
  KINDS.forEach((key) => [false, true].forEach((on) => {
    const id = `pin-${key}${on ? "-on" : ""}`;
    const img = new Image(52, 62);
    img.onload = () => !map.hasImage(id) && map.addImage(id, img, { pixelRatio: 2 });
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(pinSvg(CATS[key], on))}`;
  }));
}

function placeData() {
  const showing = visiblePlaces();
  const pickRank = new Map((picks || []).map((p, n) => [p.id, n]));
  return {
    type: "FeatureCollection",
    features: showing.map((p, n) => ({
      type: "Feature",
      properties: {
        id: p.id, name: p.name, cat: p.cat, color: CATS[p.cat].color, on: p.id === chosen?.id,
        rank: p.id === chosen?.id ? 0 : pickRank.has(p.id) ? 1 + pickRank.get(p.id) : 10 + n,

        delay: Math.min(0.7, (n / Math.max(1, showing.length)) * 0.7),
      },
      geometry: { type: "Point", coordinates: [p.point[1], p.point[0]] },
    })),
  };
}

const popScale = (t) => (t === null ? 1
  : ["interpolate", ["linear"], ["-", t, ["get", "delay"]], 0, 0, 0.22, 1.22, 0.36, 0.94, 0.45, 1]);

function stylePins(t = null) {
  if (!map.getLayer("place-pin")) return;
  const pop = popScale(t);
  map.setLayoutProperty("place-pin", "icon-size",
    ["interpolate", ["linear"], ["zoom"], 12, ["*", 0.75, pop], 15, ["*", 1.05, pop], 18, ["*", 1.3, pop]]);
  map.setPaintProperty("place-dot", "circle-radius",
    ["interpolate", ["linear"], ["zoom"], 11, ["*", 2.5, pop], 15, ["*", 5, pop]]);
}

let popFrame = 0;
function popPins() {
  cancelAnimationFrame(popFrame);
  if (reduceMotion) return stylePins();
  const start = performance.now();
  const step = (now) => {
    const t = (now - start) / 600;
    if (t >= 1.15) return stylePins();
    stylePins(t);
    popFrame = requestAnimationFrame(step);
  };
  popFrame = requestAnimationFrame(step);
}

function addPlaceLayers() {
  if (map.getLayer("place-pin")) return;
  addPinImages();
  if (!map.getSource("places")) map.addSource("places", { type: "geojson", data: placeData() });

  map.addLayer({ id: "place-dot", type: "circle", source: "places",
    paint: { "circle-color": ["get", "color"], "circle-stroke-color": "#10151b", "circle-stroke-width": 1.2 } });
  map.addLayer({ id: "place-pin", type: "symbol", source: "places",
    layout: {
      "icon-image": ["concat", "pin-", ["get", "cat"], ["case", ["get", "on"], "-on", ""]],
      "icon-anchor": "bottom", "icon-padding": 1, "symbol-sort-key": ["get", "rank"],
      "icon-allow-overlap": ["step", ["zoom"], false, 16, true],
    } });
  map.addLayer({ id: "place-label", type: "symbol", source: "places", minzoom: 15.5,
    layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 12, "text-max-width": 9,
              "text-offset": [0, 0.5], "text-anchor": "top", "symbol-sort-key": ["get", "rank"] },
    paint: { "text-color": ["case", ["get", "on"], "#7eeadb", "#dfe4e8"], "text-halo-color": "rgba(6, 8, 10, .9)", "text-halo-width": 1.5 } });
  stylePins();
  ["place-pin", "place-dot"].forEach((layer) => {
    map.on("click", layer, (e) => choosePlace(e.features[0].properties.id));
    map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
  });
}

function drawPlaces() {
  if (map.getSource("places")) map.getSource("places").setData(placeData());
}

const near = (a, b) => {
  const dy = (a[0] - b[0]) * 111320, dx = (a[1] - b[1]) * 111320 * Math.cos(a[0] * Math.PI / 180);
  return Math.hypot(dx, dy);
};

async function patientFetch(url, tries = 3) {
  for (let n = 1; ; n++) {
    try {
      return await fetch(url);
    } catch {
      if (n >= tries) throw new Error("Can't reach FlowFind's server. Check that it is still running, then try again.");
      await new Promise((r) => setTimeout(r, 2500 * n));
    }
  }
}

function viewBox() {
  const b = map.getBounds(), c = map.getCenter(), far = 0.45;
  return [Math.max(b.getSouth(), c.lat - far), Math.max(b.getWest(), c.lng - far), Math.min(b.getNorth(), c.lat + far), Math.min(b.getEast(), c.lng + far)]
    .map((v) => +v.toFixed(3));
}
const boxOf = new WeakMap();
const whereOf = (at) => `lat=${at[0]}&lon=${at[1]}&box=${boxOf.get(at)}`;
const size = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const overlapOf = (a, b) => size([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);

function loadPlaces() {
  return (areaReady = findPlaces());
}
async function findPlaces() {
  if (tooFar()) return askToZoom();
  failed = false;
  const c = map.getCenter(), at = [c.lat, c.lng], token = ++placesToken;
  loading = true;
  askedAt = at;
  boxOf.set(at, viewBox());
  $("places-status").textContent = "Finding places nearby…";
  $("places-status").hidden = false;
  $("area-btn").hidden = true;
  $("place-list").innerHTML = skeleton();
  closePlace();

  if (!loadedAt || near(loadedAt, at) > NEW_TOWN_M) {
    places = [];
    askToken++;
    $("ask-by").classList.remove("is-thinking");
    picks = null;
    cat = "all";
    openOnly = false;
    $("ask-answer").hidden = true;
    showCats();
    drawPlaces();
    showMoment();
    showLate();
  }
  try {
    const asked = patientFetch(`/api/explore/places?${whereOf(at)}`);
    asked.catch(() => {});
    if (early && covers(early.box, viewBox())) await showEarly(early, at, token, asked);
    const response = await asked, data = await response.json();
    if (token !== placesToken) return;
    if (!response.ok) throw new Error(data.error);
    loading = false;
    const popped = places.length > 0 && loadedAt === at;
    places = popped ? together(data.places) : data.places;
    reviewsOn.value = data.reviews;
    loadedAt = at;
    areaZone = data.tz;
    picks = null;
    $("ask-answer").hidden = true;
    showPlaces();
    showMoment();
    if (!popped) popPins();
    loadPhotos(at, token);
    gotLast = data.places.length;
    if (data.more) topUp(at, token);
    checkArea();
  } catch (err) {
    if (token !== placesToken) return;
    loading = false;
    failed = true;
    if (loadedAt !== at) $("place-list").innerHTML = "";
    $("places-status").hidden = false;
    $("places-status").textContent = err.message || "Places are unavailable right now.";
    $("area-btn").textContent = "Try again";
    $("area-btn").hidden = false;
  }
}

async function showEarly(found, at, token, asked) {
  if (!found.data) await Promise.race([found.ready, asked.catch(() => {})]);
  if (!found.data || token !== placesToken || (loadedAt && near(loadedAt, at) <= NEW_TOWN_M)) return;
  places = found.data.places;
  areaZone = found.data.tz;
  loadedAt = at;
  picks = null;
  showPlaces();
  showMoment();
  popPins();
}

function together(next) {
  const spots = new Set(next.map((p) => p.name.toLowerCase())), ids = new Set(next.map((p) => p.id));
  return next.concat(places.filter((p) => !ids.has(p.id) && !spots.has(p.name.toLowerCase()))).sort((a, b) => a.metres - b.metres);
}

const LATER = [0.1, 0.3, 0.5, 1, 1, 2, 2, 3, 5, 5, 10, 15, 20];
let gotLast = 0;
async function topUp(at, token, round = 0) {
  if (round >= LATER.length) return;
  await new Promise((r) => setTimeout(r, LATER[round] * 1000));
  if (token !== placesToken) return;
  try {
    const data = await (await fetch(`/api/explore/places?${whereOf(at)}&have=${gotLast}`)).json();
    if (token !== placesToken) return;
    if (!data.places) throw new Error(data.error);
    gotLast = data.places.length;
    if (data.more) data.places = together(data.places);
    const have = new Map(places.map((p) => [p.id, p]));
    const news = data.places.length !== places.length || data.places.some((p) => p.photo && !have.get(p.id)?.photo && !badPhotos.has(p.photo));
    if (news) {
      places = data.places.map((p) => ({ ...p, site_photo: p.site_photo || have.get(p.id)?.site_photo }));
      if (chosen) chosen = places.find((p) => p.id === chosen.id) || chosen;
      refreshList();
      showMoment();
      loadPhotos(at, token);
    }
    if (!data.more) return loadPhotos(at, token);
  } catch {  }
  topUp(at, token, round + 1);
}

function refreshList() {
  if ($("places-view").hidden) return drawPlaces();
  const scroll = $("explore-panel").scrollTop;
  showPlaces();
  $("explore-panel").scrollTop = scroll;
}

let photosFor = 0;
async function loadPhotos(at, token) {
  if (photosFor === token) return;
  photosFor = token;
  for (let batch = 0; batch < 60; batch++) {
    try {
      const { photos, left } = await (await fetch(`/api/explore/photos?${whereOf(at)}`)).json();
      if (token !== placesToken) return;
      const added = places.filter((p) => photos[p.id] && !photoOf(p));
      added.forEach((p) => (p.site_photo = photos[p.id]));
      if (added.length) refreshList();
      if (!left) break;
    } catch { break;  }
  }
  if (photosFor === token) photosFor = 0;
}

const NEW_TOWN_M = 3500;
const skeleton = () => Array.from({ length: 4 }, () =>
  `<li class="pl-ghost" aria-hidden="true"><i></i><i></i><i></i></li>`).join("");

const TOO_WIDE = 260, TILE = 360 / 2 ** 14;
const tilesIn = ([s, w, n, e]) => ((e - w) / TILE) * ((n - s) / TILE / Math.cos(((n + s) / 2) * Math.PI / 180));
const tooFar = () => map.getZoom() < 11 || tilesIn(viewBox()) > TOO_WIDE;

let areaTimer = 0, failed = false, arriving = false;
function askToZoom() {
  clearTimeout(areaTimer);
  $("area-btn").textContent = "Too far out. Zoom in to search here";
  $("area-btn").hidden = false;
  if (places.length) return;
  $("places-status").textContent = "Zoom in to a town to see its places.";
  $("places-status").hidden = false;
}

function checkArea() {
  if (!exploring) return;
  if (tooFar()) return askToZoom();

  const last = loading ? askedAt : loadedAt;
  if (arriving || (!last && !failed)) {
    arriving = false;
    return loadPlaces();
  }
  if (!last) return;
  const c = map.getCenter();
  const moved = near(last, [c.lat, c.lng]), searched = boxOf.get(last), now = viewBox();
  const halfWide = near([c.lat, searched[1]], [c.lat, searched[3]]) / 2;
  clearTimeout(areaTimer);
  if (moved > Math.max(NEW_TOWN_M, halfWide)) areaTimer = setTimeout(() => exploring && !map.isMoving() && !tooFar() && loadPlaces(), 500);

  const worthIt = overlapOf(now, searched) < size(now) * 0.8 || (halfWide > 4000 && size(now) < size(searched) / 3);
  $("area-btn").textContent = "Search this area";
  $("area-btn").hidden = !worthIt || loading;
}
map.on("moveend", () => {
  clearTimeout(earlyTimer);
  earlyTimer = setTimeout(lookEarly, 900);
  checkArea();
});
$("area-btn").addEventListener("click", () => {
  if (!tooFar()) return loadPlaces();
  arriving = true;
  map.easeTo({ zoom: Math.max(12.5, map.getZoom() + Math.log2(tilesIn(viewBox()) / TOO_WIDE) / 2 + 0.3), duration: reduceMotion ? 0 : 1200 });
});

function visiblePlaces() {
  if (picks) return picks.map((p) => places.find((x) => x.id === p.id)).filter(Boolean);
  return places.filter((p) => inGroup(p, cat) && (!openOnly || p.open_now === true));
}

const distance = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);
const walk = (m) => `${Math.max(1, Math.round(m / 80))} min walk`;
const closing = (p) => (p.closes === "24:00" ? "Open all day" : p.closes ? `Open until ${p.closes}` : "Open");
const art = (p, cls = "pl-art") =>
  `<span class="${cls}" style="--c:${CATS[p.cat].color}"><svg viewBox="0 0 24 24" aria-hidden="true">${CATS[p.cat].icon}</svg></span>`;
const badPhotos = new Set();
const photoOf = (p) => [p.photo, p.site_photo].find((url) => url && !badPhotos.has(url));
let badTimer = 0;
function dropPhoto(img) {
  badPhotos.add(img.dataset.url);
  clearTimeout(badTimer);
  badTimer = setTimeout(() => exploring && refreshList(), 800);
}

function goodPhoto(img) {
  const shape = img.naturalWidth / img.naturalHeight;
  if (img.naturalWidth < 320 || shape < 0.6 || shape > 3) return dropPhoto(img);
  img.classList.add("is-in");
}
const chips = (p) => (p.highlights || []).map((h) => `<i>${esc(h)}</i>`).join("");

function showCats() {
  const openCount = places.filter((p) => p.open_now === true).length;
  $("cat-row").innerHTML = Object.entries(GROUPS).map(([key, g]) =>
    `<button type="button" data-cat="${key}" aria-pressed="${key === cat}">${g.name}</button>`).join("")
    + `<button type="button" class="cat-open" data-open aria-pressed="${openOnly}"><span class="dot-open" aria-hidden="true"></span>Open now<small>${openCount}</small></button>`;
}

function hoursLine(p) {
  if (p.open_now === true) return `<em class="is-open">${p.closes === "24:00" && p.today?.[0]?.[0] === "00:00" ? "Open around the clock" : `Open until ${p.closes === "24:00" ? "midnight" : p.closes} today`}</em>`;
  if (p.open_now !== false) return `<em class="is-closed">Hours not listed</em>`;
  const clock = at(new Date().toISOString(), areaZone), next = (p.today || []).find(([from]) => from > clock), last = (p.today || []).at(-1);
  if (next) return `<em class="is-closed">Opens at ${next[0]}, until ${next[1] === "24:00" ? "midnight" : next[1]} today</em>`;
  return `<em class="is-closed">${last ? `Closed, was open until ${last[1]}` : "Closed all day today"}</em>`;
}

function serves(p) {
  const kind = p.kind.toLowerCase();
  const more = (p.highlights || []).filter((h) => !h.startsWith("Nearest") && !h.startsWith("Open") && !kind.includes(h.toLowerCase().split(" ")[0]));
  return [p.kind, ...more].join(", ").replace(/, ([A-Z])(?=[a-z])/g, (_, c) => `, ${c.toLowerCase()}`);
}

const wide = (url) => url.replace(/(commons\.wikimedia\.org\/.*[?&]width=)\d+/, "$1960");

function cardHtml(p, why) {
  const photo = photoOf(p);
  return `<li><button type="button" data-id="${esc(p.id)}" class="pcard${photo ? "" : " is-plain"}${p.id === chosen?.id ? " on" : ""}" style="--c:${CATS[p.cat].color}">
      ${photo ? `<span class="pc-media" aria-hidden="true"><img src="${esc(wide(photo))}" data-url="${esc(photo)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="dropPhoto(this)" onload="goodPhoto(this)"></span>`
              : `<span class="pc-icon" aria-hidden="true"><svg viewBox="0 0 24 24">${CATS[p.cat].icon}</svg></span>`}
      <span class="pc-body">
        <span class="pc-top"><b class="pc-name">${esc(p.name)}</b><span class="pc-far">${distance(p.metres)}</span></span>
        ${why ? `<span class="pc-why">${esc(why)}</span>` : `<span class="pc-serves">${esc(serves(p))}</span>`}
        <span class="pc-hours">${hoursLine(p)}</span>
      </span>
    </button></li>`;
}

function showPlaces() {
  showCats();

  const list = visiblePlaces();
  if (!picks) list.sort((a, b) => !photoOf(a) - !photoOf(b) || a.metres - b.metres);
  const reasons = new Map((picks || []).map((p) => [p.id, p.reason]));
  $("places-status").hidden = list.length > 0;
  if (!list.length) $("places-status").textContent = picks ? "Nothing nearby fits that." : "No places like that nearby right now.";
  const shown = list.slice(0, LIST_MAX), plain = picks ? -1 : shown.findIndex((p) => !photoOf(p));
  $("place-list").innerHTML = shown.map((p, n) =>
    (n === plain && n ? `<li class="pl-break">Also nearby</li>` : "") + cardHtml(p, reasons.get(p.id))).join("")
    + (list.length > LIST_MAX ? `<li class="pl-more">${list.length - LIST_MAX} more further away. Pick a kind above or move the map to see them.</li>` : "");
  drawPlaces();
  showLate();
}

$("cat-row").addEventListener("click", (e) => {
  const button = e.target.closest("button");
  if (!button) return;
  if (button.hasAttribute("data-open")) openOnly = !openOnly;
  else cat = button.dataset.cat;
  clearPicks();
  popPins();
});
$("place-list").addEventListener("click", (e) => {
  const button = e.target.closest("button[data-id]");
  if (button) choosePlace(button.dataset.id, true);
});

let askToken = 0;

function showPicks(list) {
  picks = list;
  showPlaces();
  popPins();
  if (!picks.length) return;
  const bounds = picks.map((p) => places.find((x) => x.id === p.id)).filter(Boolean)
    .reduce((b, p) => b.extend([p.point[1], p.point[0]]), new maplibregl.LngLatBounds());
  fitOpen(bounds, { maxZoom: 16, duration: 1000 });
}

function sendOff() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const button = document.querySelector(".ask-go");
  button.animate([{ transform: "none", boxShadow: "0 0 0 0 rgba(79, 224, 200, .55)" }, { transform: "scale(.88)", offset: .2 },
    { transform: "none", boxShadow: "0 0 0 12px rgba(79, 224, 200, 0)" }], { duration: 600, easing: "ease-out" });
  button.firstElementChild.animate([
    { transform: "none", easing: "cubic-bezier(.5, 0, .9, .4)" },
    { transform: "translateY(-30px) scale(.7)", offset: .42 },
    { transform: "translateY(30px) scale(.7)", offset: .43, easing: "cubic-bezier(.2, .9, .3, 1.2)" },
    { transform: "none" }], { duration: 600 });
}

async function askFor(query) {
  sendOff();
  $("ask-input").value = query;
  if (loadedAt && !loading && tooFar() && overlapOf(viewBox(), boxOf.get(loadedAt)) === 0) {
    $("ask-answer").hidden = false;
    $("ask-by").textContent = "";
    return void ($("ask-summary").textContent = "You're zoomed out too far. Zoom in to a town, then ask again.");
  }
  if (loading || !loadedAt) {
    $("ask-answer").hidden = false;
    $("ask-summary").textContent = "Finding this area's places first…";
    $("ask-by").textContent = "";
    await (loading ? areaReady : loadPlaces());
    if (!loadedAt) return void ($("ask-summary").textContent = "Zoom in to a town first, then ask again.");
  }
  const token = ++askToken, where = `q=${encodeURIComponent(query)}&${whereOf(loadedAt)}`;
  closePlace();
  $("ask-input").value = query;
  $("ask-answer").hidden = false;
  $("ask-summary").textContent = "Here's a first look…";
  $("ask-by").textContent = "Gemini is picking the best ones";
  $("ask-by").classList.add("is-thinking");
  fetch(`/api/explore/ask?${where}&quick=1`).then((r) => r.json()).then((quick) => {
    if (token === askToken && $("ask-by").classList.contains("is-thinking") && quick.picks?.length) showPicks(quick.picks);
  }).catch(() => {});
  try {
    const response = await patientFetch(`/api/explore/ask?${where}`);
    const data = await response.json();
    if (token !== askToken) return;
    if (!response.ok) throw new Error(data.error);
    $("ask-summary").textContent = data.summary;
    $("ask-by").textContent = data.ai ? `Picked by ${data.ai} from the places on this map` : "Matched by keywords";
    showPicks(data.picks);
  } catch (err) {
    if (token === askToken) $("ask-summary").textContent = err.message || "Search is unavailable right now.";
  } finally {
    if (token === askToken) $("ask-by").classList.remove("is-thinking");
  }
}

function clearPicks() {
  askToken++;
  $("ask-by").classList.remove("is-thinking");
  picks = null;
  $("ask-answer").hidden = true;
  $("ask-input").value = "";
  showPlaces();
}

$("ask-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const query = $("ask-input").value.trim();
  if (query.length >= 2) askFor(query);
});
$("ask-ideas").addEventListener("click", (e) => {
  if (e.target.closest("button")) askFor(e.target.closest("button").textContent);
});
$("ask-clear").addEventListener("click", () => { clearPicks(); popPins(); });

let sky = null, skyAt = 0, skyFor = null;

async function showMoment() {
  const clockThere = at(new Date().toISOString(), areaZone);
  $("moment-time").textContent = clockThere;

  if (loadedAt && (Date.now() - skyAt > 15 * 60e3 || skyFor !== loadedAt)) {
    skyFor = loadedAt;
    try {
      sky = await (await fetch(`/api/weather?lat=${loadedAt[0]}&lon=${loadedAt[1]}`)).json();
      skyAt = Date.now();
    } catch { sky = null; }
  }
  $("moment-sky").textContent = sky?.condition ? `${Math.round(sky.temperature)}° · ${sky.condition}` : "";

  const open = places.filter((p) => p.open_now === true);
  const known = places.filter((p) => p.open_now !== null && p.open_now !== undefined).length;
  $("moment-open").innerHTML = places.length && !known ? "<p>No opening hours are listed around here.</p>" : places.length ? `
    <div class="open-bar">${KINDS.map((k) => {
      const n = open.filter((p) => p.cat === k).length;
      return n ? `<span style="flex:${n};background:${CATS[k].color}" title="${CATS[k].name}: ${n} open"></span>` : "";
    }).join("")}</div>
    <p><b>${open.length}</b> open now <span>of ${known} with listed hours</span></p>` : "";
  $("moment-open").setAttribute("aria-label", `${open.length} places open now`);

  const tip = suggestion(parseInt(clockThere), sky, open);
  $("moment-tip").textContent = tip.text;
  $("moment-go").hidden = !tip.cat || !places.length;
  $("moment-go").textContent = tip.button || "";
  $("moment-go").dataset.cat = tip.cat || "";
  $("moment-go").dataset.open = tip.open ? "1" : "";
}

function suggestion(hour, w, open) {
  const cold = w && (w.temperature < 5 || /rain|snow|drizzle|storm|shower/i.test(w.condition || ""));
  const groups = ["eat", "drink", "see"], among = (list) => (g) => list.filter((p) => inGroup(p, g)).length;
  const count = among(open), all = among(places), most = (n) => groups.reduce((a, b) => (n(b) > n(a) ? b : a));
  if (!places.length) return { text: loading ? "Finding what's around here…" : "Nothing is listed around here yet." };

  const say = (g, text) => {
    if (count(g)) return { text, cat: g, open: true, button: `Show ${GROUPS[g].words} open now (${count(g)})` };
    const other = most(count);
    if (count(other)) return { text: `No ${GROUPS[g].words} nearby list themselves as open now, but other places do.`, cat: other, open: true, button: `Show ${GROUPS[other].words} open now (${count(other)})` };
    const best = all(g) ? g : most(all);
    return { text: "No listed hours say what's open, so call ahead or check before you go.", cat: best, button: `Show ${GROUPS[best].words} nearby (${all(best)})` };
  };
  if (hour < 6) return say("drink", "Late night. A few bars nearby are still serving.");
  if (hour < 11) return say("drink", "Morning: a good time for breakfast or a coffee.");
  if (hour < 15) return say("eat", "Lunchtime. Here's what's serving nearby.");
  if (hour < 18) return say("see", cold ? "Too cold for a stroll? Museums stay warm and open until early evening." : "Nice out. Something to see before it gets dark?");
  if (hour < 22) return say("eat", cold ? "A cold evening: a warm dinner nearby." : "Dinner time. Restaurants open now:");
  return say("drink", "Still going? Bars open now nearby.");
}

$("moment-go").addEventListener("click", () => {
  cat = $("moment-go").dataset.cat;
  openOnly = Boolean($("moment-go").dataset.open);
  closePlace();
  clearPicks();
  popPins();
});
setInterval(() => exploring && showMoment(), 60e3);

const lateness = (closes) => {
  const [h, m] = closes.split(":").map(Number);
  return (h < 6 ? h + 24 : h) * 60 + m;
};

function showLate() {
  const late = places.filter((p) => ["food", "cafe", "drinks"].includes(p.cat) && p.closes
                                   && lateness(p.closes) >= 23 * 60).slice(0, 5);

  const shown = late.length ? late : KINDS.map((k) => places.find((p) => p.cat === k)).filter(Boolean).sort((a, b) => a.metres - b.metres);
  $("late-title").textContent = late.length || !places.length ? "Open late tonight" : "Closest of each kind";
  $("late-list").innerHTML = shown.length ? shown.map((p) => `
    <li><button type="button" data-id="${esc(p.id)}">
      ${art(p, "late-art")}
      <span class="late-text"><b>${esc(p.name)}</b><span>${esc(p.kind)} · ${distance(p.metres)}</span></span>
      <span class="late-time">${!late.length ? walk(p.metres) : p.closes === "24:00" ? "24 h" : `until ${p.closes}`}</span>
    </button></li>`).join("")
    : `<li class="late-none">${loading ? "Finding places nearby…" : "Nothing is listed around here yet."}</li>`;
}
$("late-list").addEventListener("click", (e) => {
  const button = e.target.closest("button[data-id]");
  if (button) choosePlace(button.dataset.id, true);
});

const stars = (n) => `<span class="stars" role="img" aria-label="${n} out of 5 stars" style="--n:${n}"></span>`;
const FACTS = [
  ["outdoor_seating", "yes", "Outdoor seating"], ["takeaway", "yes", "Takeaway"],
  ["diet:vegetarian", ["yes", "only"], "Vegetarian options"], ["diet:vegan", ["yes", "only"], "Vegan options"],
  ["wheelchair", "yes", "Wheelchair accessible"],
];

function choosePlace(id, fly = false) {
  const place = places.find((p) => p.id === id);
  if (!place) return;
  chosen = place;
  document.querySelectorAll("#place-list button").forEach((b) => b.classList.toggle("on", b.dataset.id === id));
  drawPlaces();
  map.easeTo({ center: [place.point[1], place.point[0]], zoom: Math.max(map.getZoom(), fly ? 16 : 15),
               duration: reduceMotion ? 0 : 900 });
  $("places-view").hidden = true;
  $("place-card").hidden = false;
  $("place-card").scrollTop = 0;
  showPlace(place, null);
  fetch(`/api/explore/place?id=${encodeURIComponent(id)}&lat=${loadedAt[0]}&lon=${loadedAt[1]}`)
    .then((r) => r.json())
    .then((more) => chosen?.id === id && showPlace(place, more))
    .catch(() => chosen?.id === id && showPlace(place, { failed: true }));
}

function closePlace() {
  if (!chosen) return;
  chosen = null;
  $("place-card").hidden = true;
  $("places-view").hidden = false;
  drawPlaces();
  document.querySelectorAll("#place-list button").forEach((b) => b.classList.remove("on"));
}
$("place-back").addEventListener("click", closePlace);
document.addEventListener("keydown", (e) => e.key === "Escape" && exploring && closePlace());

function showPlace(p, more) {
  const t = p.tags;
  const facts = FACTS.filter(([key, want]) => [].concat(want).includes(t[key])).map(([, , label]) => `<li>${label}</li>`);
  const hours = t.opening_hours ? t.opening_hours.split(";").map((h) => `<li>${esc(h.trim())}</li>`).join("") : "";
  const open = p.open_now === true ? `<i class="is-open">${closing(p)}</i>` : p.open_now === false ? `<i class="is-closed">Closed now</i>` : "";
  const site = t.website ? `<a href="${esc(t.website)}" target="_blank" rel="noopener">Website</a>` : "";
  const phone = t.phone ? `<a href="tel:${esc(t.phone.replace(/\s/g, ""))}">Call</a>` : "";
  const photo = photoOf(p) || more?.about?.image || more?.photo;
  $("place-body").innerHTML = `
    <div class="place-hero" style="--c:${CATS[p.cat].color}">
      ${photo ? `<img src="${esc(wide(photo))}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ""}
      <svg viewBox="0 0 24 24" aria-hidden="true">${CATS[p.cat].icon}</svg>
    </div>
    <span class="place-kind"><svg viewBox="0 0 24 24" aria-hidden="true" style="color:${CATS[p.cat].color}">${CATS[p.cat].icon}</svg>${esc(p.kind)}</span>
    <h2 class="place-name">${esc(p.name)}</h2>
    <p class="place-where">${p.address ? `${esc(p.address)}<br>` : ""}${distance(p.metres)} · ${walk(p.metres)} ${open}</p>
    <div class="place-actions">
      <button type="button" class="place-go" id="place-go">Directions</button>${site}${phone}
    </div>
    ${p.highlights?.length ? `<div class="pc-tags place-tags" style="--c:${CATS[p.cat].color}">${chips(p)}</div>` : ""}
    ${facts.length ? `<ul class="place-facts">${facts.join("")}</ul>` : ""}
    ${aboutHtml(more)}
    ${googleReviewsHtml(more)}
    ${more ? reviewLinks(p, more) : ""}
    ${hours ? `<h3>Opening hours</h3><ul class="place-hours">${hours}</ul>` : ""}`;
  $("place-go").addEventListener("click", () => {
    showTab("routes");
    history.replaceState(null, "", "#routes");
    setStop("to", { lat: p.point[0], lon: p.point[1], name: p.name });
  });
}

function aboutHtml(more) {
  if (!more) return `<p class="place-loading">Loading more about this place…</p>`;
  if (!more.about?.text) return "";
  return `<h3>About</h3><p class="place-about">${esc(more.about.text)}</p>
    ${more.about.url ? `<a class="place-source" href="${esc(more.about.url)}" target="_blank" rel="noopener">From Wikipedia</a>` : ""}`;
}

const searchFor = (p) => `${p.name}, ${p.address || ""} ${$("place-name").textContent === "Your area" ? "" : $("place-name").textContent}`
  .replace(/\s+/g, " ").trim();

function reviewLinks(p, more) {
  if (more?.reviews?.reviews?.length) return "";
  return `<h3>Reviews</h3>
    <p class="place-note">See what visitors say about ${esc(p.name)}:</p>
    <div class="review-links">
      <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(searchFor(p))}" target="_blank" rel="noopener">
        <b>Google Maps</b><span>Ratings, reviews and photos</span></a>
      <a href="https://www.tripadvisor.com/Search?q=${encodeURIComponent(searchFor(p))}" target="_blank" rel="noopener">
        <b>Tripadvisor</b><span>Traveller reviews</span></a>
    </div>`;
}

function googleReviewsHtml(more) {
  const r = more?.reviews;
  if (!more?.reviews_source || !r || !r.reviews?.length) return "";
  return `<h3>Reviews on Google</h3>
    <div class="rating">${r.rating ? `<b>${r.rating.toFixed(1)}</b>${stars(r.rating)}` : ""}
      <span>${r.count.toLocaleString()} review${r.count === 1 ? "" : "s"}</span></div>
    <ol class="reviews">${r.reviews.map((v) => `
      <li><div class="rv-head">${v.photo ? `<img src="${esc(v.photo)}" alt="" referrerpolicy="no-referrer">` : ""}
        <span><b>${v.author_url ? `<a href="${esc(v.author_url)}" target="_blank" rel="noopener">${esc(v.author)}</a>` : esc(v.author)}</b>
        ${stars(v.stars)} <small>${esc(v.when)}</small></span></div>
        <p>${esc(v.text)}</p></li>`).join("")}</ol>`;
}
