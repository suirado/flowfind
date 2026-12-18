const $ = (id) => document.getElementById(id);
const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const CACHE_SECONDS_MS = 2 * 60 * 1000;
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

function stored(key, empty) {
  try { return JSON.parse(localStorage.getItem(key)) || empty; } catch { return empty; }
}
const SAVED_VIEWS = stored("flowfind-views", {});

function savedStyle() {
  const style = buildMapStyle();
  [["buildings", "building-3d"], ["terrain", "relief"]].forEach(([view, id]) => {
    const layer = SAVED_VIEWS[view] === false && style.layers.find((l) => l.id === id);
    if (layer) layer.layout = { ...layer.layout, visibility: "none" };
  });
  return style;
}

const map = new maplibregl.Map({
  container: "map",
  style: savedStyle(),
  center: [DEFAULT_CENTER[1], 28],
  zoom: 1.7,
  maxZoom: 19,
  maxPitch: 65,
  attributionControl: false,
  pixelRatio: Math.min(window.devicePixelRatio, 2),
  fadeDuration: 150,
});

const earlyFix = navigator.geolocation && new Promise((resolve) => {
  navigator.geolocation.getCurrentPosition(resolve, (err) => resolve({ err }),
    { enableHighAccuracy: false, timeout: 9000, maximumAge: 30 * 60 * 1000 });
});

let focus = null;
let incidents = [];
let userMarker = null;
const shown = { traffic: true, incidents: true };

let toastTimer;
function toast(message, ms = 4500) {
  $("toast").textContent = message;
  $("toast").hidden = false;
  requestAnimationFrame(() => $("toast").classList.add("show"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $("toast").classList.remove("show");
    setTimeout(() => ($("toast").hidden = true), 300);
  }, ms);
}

function distanceKm([lat1, lon1], [lat2, lon2]) {
  const rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
            Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

let spinning = !reduceMotion;
function spin() {
  if (!spinning || map.isMoving()) return;
  const c = map.getCenter();

  map.easeTo({ center: [c.lng - 120, c.lat], duration: 30000, easing: (t) => t });
}
map.on("moveend", () => spinning && spin());
map.on("mousedown", () => (spinning = false));
map.on("touchstart", () => (spinning = false));
map.on("wheel", () => (spinning = false));

map.dragRotate.disable();
const ORBIT = { turn: 0.28, tilt: 0.2, ease: 0.16 };
let orbit = null, orbitGoal = null, orbitFrame = null;

map.getCanvasContainer().addEventListener("contextmenu", (e) => e.preventDefault());
map.getCanvasContainer().addEventListener("mousedown", (e) => {
  if (e.button !== 2 && !(e.button === 0 && e.ctrlKey)) return;
  e.preventDefault();
  e.stopPropagation();
  spinning = false;
  map.stop();
  orbit = { x: e.clientX, y: e.clientY, bearing: map.getBearing(), pitch: map.getPitch() };
  orbitGoal = { bearing: orbit.bearing, pitch: orbit.pitch };
}, true);

addEventListener("mousemove", (e) => {
  if (!orbit) return;
  orbitGoal.bearing = orbit.bearing + (e.clientX - orbit.x) * ORBIT.turn;
  orbitGoal.pitch = Math.min(map.getMaxPitch(), Math.max(0, orbit.pitch - (e.clientY - orbit.y) * ORBIT.tilt));
  if (!orbitFrame) orbitFrame = requestAnimationFrame(glide);
});
addEventListener("mouseup", () => (orbit = null));

function glide() {
  const bearing = map.getBearing(), pitch = map.getPitch();
  const db = ((orbitGoal.bearing - bearing + 540) % 360) - 180, dp = orbitGoal.pitch - pitch;
  if (Math.abs(db) < 0.02 && Math.abs(dp) < 0.02 && !orbit) { orbitFrame = null; return; }
  map.jumpTo({ bearing: bearing + db * ORBIT.ease, pitch: pitch + dp * ORBIT.ease });
  orbitFrame = requestAnimationFrame(glide);
}

map.on("load", () => {
  if (LIVE) {

    map.addSource("traffic", {
      type: "vector",
      tiles: [`${location.origin}/tiles/flow/{z}/{x}/{y}.pbf`],
      minzoom: 8, maxzoom: 16,
      attribution: "Traffic © TomTom",
    });
    liveTrafficLayers().forEach((l) => map.addLayer(l, "building-3d"));
    setInterval(() => map.getSource("traffic").reload?.(), CACHE_SECONDS_MS);
  } else {
    demoTrafficLayers(new Date().getMinutes()).forEach((l) => map.addLayer(l, "building-3d"));
  }
  map.addSource("incident-lines", { type: "geojson", lineMetrics: true, data: incidentLines() });

  map.addSource("incident-points", {
    type: "geojson", data: incidentPoints(), cluster: true, clusterRadius: 42, clusterMaxZoom: 14,
    clusterProperties: { worst: ["max", ["get", "rank"]] },
  });
  incidentLineLayers().forEach((l) => map.addLayer(l, "building-3d"));
  labelLayers().forEach((l) => map.addLayer(l));

  incidentPinLayers().forEach((l) => map.addLayer(l, "label-district"));
  addIncidentIcons();
  restoreViews();
  spin();
  findUser(earlyFix);
});

function addIncidentIcons() {

  Object.entries(ICONS).forEach(([kind, paths]) => {
    [["", "#15171a"], ["-big", "#ffffff"]].forEach(([suffix, stroke]) => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none"
        stroke="${stroke}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
      const img = new Image(48, 48);
      img.onload = () => !map.hasImage(`inc-${kind}${suffix}`) && map.addImage(`inc-${kind}${suffix}`, img, { pixelRatio: 2 });
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    });
  });
}

const iconOf = (i) => (ICONS[i.icon] ? i.icon : ICONS[i.kind] ? i.kind : "hazard");

function incidentPoints() {
  return {
    type: "FeatureCollection",
    features: incidents.map((i, n) => isPicked(i) && ({
      type: "Feature",
      properties: { n, severity: i.severity, kind: iconOf(i), big: Boolean(i.big),
                    rank: { minor: 1, moderate: 2 }[i.severity] || 3 },
      geometry: { type: "Point", coordinates: [i.point[1], i.point[0]] },
    })).filter(Boolean),
  };
}

function incidentLines() {
  return {
    type: "FeatureCollection",
    features: incidents.filter((i) => i.line.length > 1 && isPicked(i)).map((i) => ({
      type: "Feature",
      properties: { severity: i.severity },
      geometry: { type: "LineString", coordinates: i.line.map(([lat, lon]) => [lon, lat]) },
    })),
  };
}

function setLayers(prefix, visible) {
  map.getStyle().layers
    .filter((l) => l.id.startsWith(prefix))
    .forEach((l) => map.setLayoutProperty(l.id, "visibility", visible ? "visible" : "none"));
}

function findUser(early) {
  if (!navigator.geolocation) return useDefault("This browser can't share a location.");
  if (early) {
    const answered = setTimeout(() => toast("Allow location access to see traffic around you.", 8000), 400);
    early.then(({ coords, err }) => {
      clearTimeout(answered);

      if (focus || map.getZoom() > 5) return coords && markUser(coords.latitude, coords.longitude);
      if (coords) goTo(coords.latitude, coords.longitude, true);
      else useDefault(err.code === err.PERMISSION_DENIED ? "Location access was declined." : "Your location couldn't be found.");
    });
    return;
  }
  toast("Allow location access to see traffic around you.", 8000);
  navigator.geolocation.getCurrentPosition(
    (pos) => goTo(pos.coords.latitude, pos.coords.longitude, true),
    (err) => useDefault(err.code === err.PERMISSION_DENIED ? "Location access was declined." : "Your location couldn't be found."),
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 5 * 60 * 1000 },
  );
}

function useDefault(reason) {
  glideNext = false;
  if (focus) return toast(`${reason} Allow location access in your browser, then press the button again.`, 7000);
  toast(`${reason} Showing ${$("place-name").textContent} instead. Press My location to try again.`, 7000);
  goTo(DEFAULT_CENTER[0], DEFAULT_CENTER[1], false);
}

let glideNext = false;
function glideTo(lat, lon) {
  const metresAway = distanceKm([map.getCenter().lat, map.getCenter().lng], [lat, lon]) * 1000;
  map.easeTo({ center: [lon, lat], zoom: map.getZoom() < 12 ? 14.2 : map.getZoom(),
               duration: reduceMotion ? 0 : metresAway < 5000 ? 1200 : 2400, essential: true,
               easing: (t) => t * t * t * (t * (6 * t - 15) + 10) });
}

function markUser(lat, lon) {
    userMarker?.remove();

    const beacon = document.createElement("div");
    beacon.className = "beacon";
    beacon.setAttribute("aria-label", "You are here");
    beacon.classList.add("is-view");
    beacon.innerHTML = `<span class="beacon-beam"></span><span class="beacon-range"><span class="beacon-ring"></span></span>
      <span class="beacon-core"><svg viewBox="0 0 24 24"><path d="M5 12c2.3-2.7 4.7-2.7 7 0s4.7 2.7 7 0"/></svg></span>`;
    userMarker = new maplibregl.Marker({ element: beacon }).setLngLat([lon, lat]).addTo(map);
    sizeBeacon();
    aimBeacon();
    followUser();
}

function goTo(lat, lon, isUser) {
  spinning = false;
  if (isUser) markUser(lat, lon);
  if (glideNext && isUser) glideTo(lat, lon);
  else map.flyTo({ center: [lon, lat], zoom: 14.2, pitch: 42, bearing: -12,
                   duration: reduceMotion ? 0 : 6500, curve: 1.6, essential: true });
  glideNext = false;
  loadArea(lat, lon);
}

const RANGE_METRES = 80;
function sizeBeacon() {
  if (!userMarker) return;
  const lat = userMarker.getLngLat().lat;
  const metresPerPixel = (40075016 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
  const px = (2 * RANGE_METRES) / metresPerPixel;
  const el = userMarker.getElement();
  el.style.setProperty("--range", `${Math.min(px, 110)}px`);
  el.classList.toggle("is-far", px < 36);
}
map.on("zoom", sizeBeacon);

let heading = null, headingSource = "view", watchId = null;

function aimBeacon() {
  if (!userMarker) return;
  const el = userMarker.getElement();
  const facing = headingSource === "view" ? map.getBearing() : heading;

  el.style.setProperty("--heading", `${facing - map.getBearing()}deg`);
  el.classList.toggle("is-view", headingSource === "view");
  el.setAttribute("aria-label", headingSource === "view" ? "You are here" : `You are here, facing ${Math.round(heading)}°`);
}
map.on("rotate", aimBeacon);

function useCompass(e) {

  const value = e.webkitCompassHeading ?? (e.absolute && e.alpha !== null ? 360 - e.alpha : null);
  if (value === null || value === undefined) return;
  heading = value;
  headingSource = "compass";
  aimBeacon();
}

function followUser() {
  if (watchId !== null || !navigator.geolocation) return;
  watchId = navigator.geolocation.watchPosition((pos) => {
    userMarker?.setLngLat([pos.coords.longitude, pos.coords.latitude]);
    moveStart(pos.coords.latitude, pos.coords.longitude);

    if (headingSource !== "compass" && pos.coords.heading !== null && !Number.isNaN(pos.coords.heading) && pos.coords.speed > 1) {
      heading = pos.coords.heading;
      headingSource = "gps";
      aimBeacon();
    }
  }, () => {}, { enableHighAccuracy: true, maximumAge: 5000 });
  addEventListener("deviceorientationabsolute", useCompass);
  addEventListener("deviceorientation", useCompass);
}

async function askForCompass() {
  if (typeof DeviceOrientationEvent?.requestPermission !== "function") return;
  try { await DeviceOrientationEvent.requestPermission(); } catch {  }
}

let moveTimer;
map.on("moveend", () => {
  clearTimeout(moveTimer);
  moveTimer = setTimeout(() => {
    if (map.getZoom() < 10) return;
    const c = map.getCenter(), here = [c.lat, c.lng];
    if (!focus || distanceKm(focus, here) > 5) loadArea(c.lat, c.lng);
    else if (!placeAt || distanceKm(placeAt, here) > 1.2) loadPlace(here);
  }, 700);
});

function loadArea(lat, lon) {
  focus = [lat, lon];
  loadTraffic();
  loadPlace();
  loadWeather();
  loadNearby();
}

let offline = false;
async function loadTraffic() {
  if (!focus) return;
  const asked = focus;
  try {
    const res = await fetch(`/api/traffic?lat=${focus[0]}&lon=${focus[1]}`);
    const data = await res.json();
    offline = false;
    if (focus !== asked) return;
    incidents = data.incidents;
    const s = data.summary;
    $("status-traffic").textContent = s.label;
    $("status-traffic").className = `chip status-traffic lvl-${s.overall}`;
    showTrafficWidget(s);
    showIncidentWidget(s);
    drawIncidents();
    if (data.insights) showInsights(data.insights);
    if (data.error) toast(data.error, 8000);
  } catch {
    if (!offline) toast("Can't reach the server. Check that the app is still running.", 8000);
    offline = true;
  }
}

let placeAt = null;
async function loadPlace(point = focus) {
  const [lat, lon] = point;
  placeAt = point;
  try {
    const place = await (await fetch(`/api/place?lat=${lat}&lon=${lon}`)).json();
    if (placeAt !== point || !place.name) return;
    $("place-name").textContent = place.name;
    document.title = `FlowFind · ${place.name}`;
  } catch {

  }
}

async function loadWeather() {
  const asked = focus, [lat, lon] = focus;
  try {
    const w = await (await fetch(`/api/weather?lat=${lat}&lon=${lon}`)).json();
    if (focus !== asked) return;
    if (w.error) throw new Error(w.error);
    $("ww-icon").innerHTML = `<svg viewBox="0 0 24 24">${w.icon_svg}</svg>`;
    $("ww-temp").textContent = `${w.temperature}°`;
    $("ww-cond").textContent = w.condition;
    $("ww-feel").textContent = w.details;
    roadTip = w.tip;
    $("ww-tip").textContent = w.tip;
    showWeatherTiles(w);
  } catch {
    $("ww-cond").textContent = "Weather is unavailable right now.";
    setTimeout(() => focus === asked && loadWeather(), 20e3);
  }
  try {
    const a = await (await fetch(`/api/air?lat=${lat}&lon=${lon}`)).json();
    if (focus !== asked) return;
    if (a.error) throw new Error(a.error);
    countTo($("ta-value"), a.index, (v) => `${Math.round(v)} · ${a.label}`);
    $("ta-needle").style.left = `${a.gauge}%`;
    $("ta-text").textContent = `PM2.5 ${a.pm25} µg · ${a.text}`;
  } catch {
    $("ta-value").textContent = "–";
    $("ta-text").textContent = "No reading right now";
  }
}

let roadTip = "", hoursNow = [];
function explainHour(e) {
  const n = e.target.closest?.("[data-hour]")?.dataset.hour, h = hoursNow[n];
  if (!h) return;
  $("wh-list").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.hour === n));
  $("ww-tip").textContent = `${h.time}:00, ${h.temp}°. ${h.chance}% chance of rain or snow${h.temp <= 1 && h.chance >= 30 ? ", so watch for ice" : ""}.`;
}
["pointerover", "focusin", "click"].forEach((type) => $("wh-list").addEventListener(type, explainHour));
const endHour = () => {
  $("wh-list").querySelectorAll(".on").forEach((b) => b.classList.remove("on"));
  $("ww-tip").textContent = roadTip;
};
$("wh-list").addEventListener("pointerleave", endHour);
$("wh-list").addEventListener("focusout", endHour);

function showWeatherTiles(w) {
  hoursNow = w.hours;
  $("wh-list").innerHTML = w.hours.map((h, n) => `
    <li><button type="button" data-hour="${n}" aria-label="${esc(h.time)}:00, ${h.temp}°, ${h.chance}% chance of rain or snow">
      <span>${esc(h.time)}</span><svg viewBox="0 0 24 24">${h.icon_svg}</svg><b>${h.temp}°</b><i style="--p:${h.chance}%"></i></button></li>`).join("");

  $("ti-value").textContent = w.ice.label;
  $("ti-text").textContent = w.ice.text;
  document.querySelector(".t-ice").dataset.level = w.ice.level;

  $("tv-value").innerHTML = w.visibility.km === null ? "–" : `${w.visibility.km}<small> km</small>`;
  $("tv-text").textContent = `${w.visibility.label} · ${w.visibility.text}`;

  const angle = Math.PI * (1 - w.sun.progress);
  $("ts-sun").setAttribute("cx", 50 + 44 * Math.cos(angle));
  $("ts-sun").setAttribute("cy", 46 - 44 * Math.sin(angle));
  $("ts-done").style.strokeDasharray = `${w.sun.progress * 100} 100`;
  document.querySelector(".t-sun").classList.toggle("is-night", !w.sun.day);
  $("ts-text").textContent = w.sun.text;
}

const TICKS = 72;
function showTicks(levels) {
  let end = 0;
  const edges = levels.map((seg) => [seg.level, end += seg.share]);
  $("ticks").innerHTML = Array.from({ length: TICKS }, (_, n) => {
    const at = ((n + 0.5) / TICKS) * end;
    return `<i class="lv-${(edges.find(([, to]) => at <= to) || ["free"])[0]}"></i>`;
  }).join("");
  $("ticks").setAttribute("aria-label", levels.map((seg) => `${seg.name} ${seg.km} km`).join(", "));
}

function showTrafficWidget(s) {
  showTicks(s.ring);
  $("wt-slowed").innerHTML = `${s.slowed_percent}<small>%</small>`;
  $("wt-level").textContent = s.label;
  $("wt-level").className = `pulse-level lvl-${s.overall}`;
  $("wt-levels").innerHTML = s.ring.map((seg) => `
    <li class="lv-${seg.level}"><b>${seg.km}<small> km</small></b><span>${seg.name}</span></li>`).join("");
}

function countTo(el, value, format = (v) => Math.round(v).toLocaleString()) {
  const from = parseFloat(el.dataset.value || 0), start = performance.now(), ms = reduceMotion ? 0 : 900;
  el.dataset.value = value;
  const step = (t) => {
    const k = ms ? Math.min(1, (t - start) / ms) : 1;
    el.innerHTML = format(from + (value - from) * (1 - (1 - k) ** 3));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function showInsights(n) {
  countTo($("si-value"), n.speed.index, (v) => `${Math.round(v)}<small>%</small>`);
  $("si-text").textContent = n.speed.text;

  $("sr-line").setAttribute("d", n.rhythm.line);
  $("sr-now").setAttribute("x1", n.rhythm.now);
  $("sr-now").setAttribute("x2", n.rhythm.now);
  $("sr-dot").style.left = `${n.rhythm.now}%`;
  $("sr-dot").style.top = `${(n.rhythm.now_y / 28) * 100}%`;
  $("sr-text").textContent = n.rhythm.text;

  countTo($("tq-value"), n.queues.cars, (v) => `${n.queues.cars ? "<small>≈ </small>" : ""}${Math.round(v).toLocaleString()}`);
  $("tq-text").textContent = n.queues.text;
  countTo($("tc-value"), n.closures.count);
  $("tc-text").textContent = n.closures.text;
  countTo($("tw-value"), n.wait.minutes, (v) => `${Math.round(v)}<small> min</small>`);
  $("tw-text").textContent = n.wait.text;

  showAhead();
}

let aheadFor = "", aheadAt = 0;
async function showAhead() {
  if (!focus || document.hidden) return;
  const key = focus.map((x) => x.toFixed(2)).join();
  if (key === aheadFor && Date.now() - aheadAt < 15 * 60e3) return;
  if (key !== aheadFor) $("s-ahead").hidden = true;
  aheadFor = key;
  aheadAt = Date.now();
  const data = await fetch(`/api/ahead?lat=${focus[0]}&lon=${focus[1]}`).then((r) => r.json()).catch(() => ({ times: [] }));
  if (key !== aheadFor) return;
  $("s-ahead").hidden = !data.times.length;
  if (!data.times.length) return;
  const mins = data.times.map((t) => t.minutes), low = Math.min(...mins), high = Math.max(...mins);
  $("sa-text").textContent = data.text;
  $("sa-note").textContent = `Minutes to drive ${data.km} km across the area. TomTom forecast.`;
  $("sa-bars").innerHTML = data.times.map((t) => {
    const tone = high - low < Math.max(1, low * 0.08) ? "" : t.minutes === low ? "is-best" : t.minutes === high ? "is-worst" : "";
    return `<li class="${tone}"><b>${Math.round(t.minutes)}</b><i style="--h:${Math.round((t.minutes / high) ** 2 * 100)}%"></i><span>${esc(t.at)}</span></li>`;
  }).join("");
}

let onlyKind = null;
let incidentKinds = [];
const isPicked = (i) => !onlyKind || (i.group || i.kind) === onlyKind;

function showIncidentWidget(s) {
  incidentKinds = s.incident_kinds;
  if (!incidentKinds.some((k) => k.level === onlyKind)) onlyKind = null;
  drawIncidentWidget();
}

function drawIncidentWidget() {
  const listed = incidents.map((i, n) => ({ ...i, n })).filter(isPicked);
  $("wi-count").textContent = listed.length;
  $("wi-kinds").innerHTML = incidentKinds.map((k) =>
    `<button type="button" class="kind kind-${esc(k.level)}" data-kind="${esc(k.level)}" aria-pressed="${k.level === onlyKind}">
      <svg viewBox="0 0 24 24">${ICONS[k.kind] || ICONS.hazard}</svg>${esc(k.name)}</button>`).join("");
  const here = userMarker ? [userMarker.getLngLat().lat, userMarker.getLngLat().lng] : focus;
  const away = (i) => (userMarker && distanceKm(here, i.point) < 100 ? `${distanceKm(here, i.point).toFixed(1)} km away · ` : "");
  $("wi-list").innerHTML = listed.slice(0, 40).map((i) => `
    <li><button data-n="${i.n}" class="sev-${esc(i.severity)}${i.kind === "closure" ? " is-big" : ""}">
      <span class="inc-kind"><svg viewBox="0 0 24 24">${ICONS[iconOf(i)]}</svg></span>
      <span class="inc-text"><b>${esc(i.type)}</b><span title="${esc(i.where)}">${away(i)}${esc(i.where)}</span></span>
      ${i.delay_min ? `<span class="inc-delay">${i.delay_estimated ? "≈" : ""}+${i.delay_min} min</span>` : ""}
      <svg class="go" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg>
    </button></li>`).join("") || `<li class="w-note">Nothing reported. Roads are clear.</li>`;
}

function pickKind(kind) {
  onlyKind = kind;
  drawIncidentWidget();
  drawIncidents();
  $("wi-list").scrollTop = 0;
}
$("wi-kinds").addEventListener("click", (e) => {
  const kind = e.target.closest("[data-kind]")?.dataset.kind;
  if (!kind) return;
  pickKind(kind === onlyKind ? null : kind);
  $("wi-kinds").querySelector(`[data-kind="${kind}"]`)?.focus();
});

const STOP_ICONS = {
  fuel: '<path d="M5 21V5a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v16M3.5 21h12M7.5 7h4v4h-4zM14 12h2a1.5 1.5 0 0 1 1.5 1.5V17a1.5 1.5 0 0 0 3 0V9l-3-3"/>',
  charging: '<path d="M13 2.5L5 13.5h6l-1 8 8-11h-6z"/>',
  pharmacy: '<path d="M9.5 4h5v5.5H20v5h-5.5V20h-5v-5.5H4v-5h5.5z"/>',
  station: '<rect x="6" y="3" width="12" height="14" rx="3"/><path d="M6 11h12M9 21l1.5-4M15 21l-1.5-4M9.5 14h.01M14.5 14h.01"/>',
};
let stopsNear = [], nearToken = 0;

async function loadNearby() {
  const token = ++nearToken, me = userMarker?.getLngLat();
  const fromMe = me && distanceKm([me.lat, me.lng], focus) < 30;
  const [lat, lon] = fromMe ? [me.lat, me.lng] : focus;
  let found = [];
  try {
    found = (await (await fetch(`/api/nearby?lat=${lat}&lon=${lon}`)).json()).stops;
  } catch {  }
  if (token !== nearToken) return;
  stopsNear = found;
  $("wn-from").textContent = found.length ? (fromMe ? "from you" : "from map centre") : "";
  $("wn-list").innerHTML = found.map((s, n) => `
    <button type="button" data-n="${n}" title="Plan a route to ${esc(s.name)}" aria-label="${esc(s.label)}: ${esc(s.name)}, ${s.minutes} min. Plan a route.">
      <svg viewBox="0 0 24 24" aria-hidden="true">${STOP_ICONS[s.kind]}</svg>
      <span class="near-text"><b>${esc(s.label)}</b>
        <span>${s.km} km${s.traffic_min ? ` · <em>+${s.traffic_min} traffic</em>` : ""} · ${esc(s.name)}</span></span>
      <b class="figure">${s.minutes}<small> min</small></b>
    </button>`).join("") || `<p class="strip-note">No drive times for this area right now.</p>`;
}
$("wn-list").addEventListener("click", (e) => {
  const s = stopsNear[e.target.closest("[data-n]")?.dataset.n];
  if (s) routeTo({ lat: s.point[0], lon: s.point[1], name: s.name });
});
setInterval(() => focus && !document.hidden && loadNearby(), 5 * 60 * 1000);

$("wi-list").addEventListener("click", (e) => {
  const button = e.target.closest("button[data-n]");
  const i = button && incidents[button.dataset.n];
  if (!i) return;
  const at = [i.point[1], i.point[0]];
  openPopup();
  map.flyTo({ center: at, zoom: Math.max(map.getZoom(), 15.5), duration: reduceMotion ? 0 : 1600 });
  map.once("moveend", () => mode === "traffic" && openPopup(at, i));
});

let popup = null;
function openPopup(at, i) {
  popup?.remove();
  popup = i ? new maplibregl.Popup({ offset: 16, focusAfterOpen: false }).setLngLat(at).setHTML(incidentPopup(i)).addTo(map) : null;
}

function markScrollable() {
  document.querySelectorAll(".widgets").forEach((col) =>
    col.classList.toggle("is-scrollable", col.scrollHeight > col.clientHeight + 2));
}
new ResizeObserver(markScrollable).observe(document.body);
document.querySelectorAll(".widgets").forEach((col) => new MutationObserver(markScrollable).observe(col, { childList: true, subtree: true }));

const nameFits = () => document.body.classList.toggle("is-far-out", map.getZoom() < 8);
map.on("zoom", nameFits);
nameFits();

const ICONS = {
  accident: '<path d="M4 15l1.6-4.6A2 2 0 0 1 7.5 9h9a2 2 0 0 1 1.9 1.4L20 15v3h-2.2M6.2 18H4v-3h16"/><circle cx="8" cy="18" r="1.6"/><circle cx="16" cy="18" r="1.6"/><path d="M9 5l1.5 2M15 5l-1.5 2M12 3.5V6"/>',
  jam: '<rect x="8" y="2.5" width="8" height="19" rx="3"/><circle cx="12" cy="7.5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="16.5" r="1.4"/>',
  closure: '<circle cx="12" cy="12" r="8.5"/><path d="M7.5 12h9"/>',
  lane: '<path d="M5 3v18M19 3v18M9.5 9.5l5 5M14.5 9.5l-5 5"/>',
  breakdown: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/>',
  fog: '<path d="M5 7h14M3 11h18M5 15h14M8 19h8"/>',
  rain: '<path d="M7 14a4 4 0 1 1 .8-7.9A5.2 5.2 0 0 1 17.9 7 3.5 3.5 0 0 1 17.5 14H7zM8.5 17l-1 3M12.5 17l-1 3M16.5 17l-1 3"/>',
  ice: '<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5"/>',
  wind: '<path d="M3 8h11a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h7"/>',
  flood: '<path d="M3 10c2-1.5 4-1.5 6 0s4 1.5 6 0 4-1.5 6 0M3 15c2-1.5 4-1.5 6 0s4 1.5 6 0 4-1.5 6 0M3 20c2-1.5 4-1.5 6 0s4 1.5 6 0 4-1.5 6 0"/>',
  roadworks: '<path d="M10.2 4h3.6l4.7 15H5.5L10.2 4zM8 11h8M6.8 15h10.4M4 19h16"/>',
  weather: '<path d="M7 16a4 4 0 1 1 .8-7.9A5.2 5.2 0 0 1 17.9 9 3.5 3.5 0 0 1 17.5 16H7zM9 19l-.6 1.5M13 19l-.6 1.5"/>',
  hazard: '<path d="M12 3.5l9 16H3l9-16zM12 10v4.5M12 17.2v.3"/>',
};

function incidentPopup(i) {
  const chips = [i.severity !== "unknown" ? i.severity : "", i.delay_min ? `${i.delay_estimated ? "about " : ""}+${i.delay_min} min wait` : "",
                 i.reports > 1 ? `${i.reports} reports` : ""]
    .filter(Boolean).map((c) => `<span class="pop-chip">${esc(c)}</span>`).join("");
  return `<div class="pop-title">${esc(i.type)}</div>
          <div class="pop-where">${esc(i.where)}</div>
          ${i.description ? `<div>${esc(i.description)}</div>` : ""}
          <div class="pop-chips">${chips}</div>`;
}

function drawIncidents() {
  map.getSource("incident-lines")?.setData(incidentLines());
  map.getSource("incident-points")?.setData(incidentPoints());
}

map.on("click", "incident-cluster", async (e) => {
  const feature = e.features[0];
  const zoom = await map.getSource("incident-points").getClusterExpansionZoom(feature.properties.cluster_id);
  map.easeTo({ center: feature.geometry.coordinates, zoom: zoom + 0.3, duration: reduceMotion ? 0 : 700 });
});
map.on("mouseenter", "incident-cluster", () => (map.getCanvas().style.cursor = "pointer"));
map.on("mouseleave", "incident-cluster", () => (map.getCanvas().style.cursor = ""));

["incident-pin", "incident-icon"].forEach((layer) => {
  map.on("click", layer, (e) => {
    const i = incidents[e.features[0].properties.n];
    if (i) openPopup(e.features[0].geometry.coordinates, i);
  });
  map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
});

function openSpace() {
  const shownSize = (selector, side) => Math.max(0, ...[...document.querySelectorAll(selector)].map((el) => el[side]));
  if (innerWidth <= 760) return { top: 0, left: 0, right: 0, bottom: Math.round(innerHeight * 0.46) };
  return { top: 0, left: shownSize(".widgets-left", "offsetWidth"), right: shownSize(".widgets-right", "offsetWidth"),

           bottom: document.body.matches(".mode-routes, .mode-explore, .hide-widgets") ? 0 : shownSize(".widgets-bottom", "offsetHeight") };
}
function centreMap() {
  const padding = openSpace();
  if (!mapReady) return map.setPadding(padding);
  if (map.isMoving()) return map.once("moveend", centreMap);
  map.easeTo({ padding, duration: reduceMotion ? 0 : 600 });
}
let settling = 0;
addEventListener("resize", () => {
  clearTimeout(settling);
  settling = setTimeout(() => fitTrip() || centreMap(), 250);
});

function fitOpen(what, { maxZoom, duration }) {
  const corners = ([w, s, e, n]) => [[s, w], [s, e], [n, e], [n, w]];
  const isRoute = Array.isArray(what) && what.length > 2;
  const all = (isRoute ? what : corners(maplibregl.LngLatBounds.convert(what).toArray().flat())).map(([lat, lon]) => new maplibregl.LngLat(lon, lat));
  const step = Math.ceil(all.length / 400), points = all.filter((p, n) => n % step === 0 || n === all.length - 1);
  const small = innerWidth <= 760, pad = openSpace(), { clientWidth: W, clientHeight: H } = map.getCanvas();
  const box = { left: pad.left + (small ? 30 : 56), right: W - pad.right - (small ? 60 : 48),
                top: small ? 170 : 190, bottom: H - pad.bottom - (small ? 78 : 92) };
  map.stop();
  const bounds = points.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds());
  const view = map.transform.clone();
  let center = bounds.getCenter(), zoom = Math.min(maxZoom, (map.cameraForBounds(bounds)?.zoom ?? 10) - 1);
  view.setPadding(pad);
  for (let n = 0; n < 16; n++) {
    view.setZoom(zoom);
    view.setCenter(center);
    const at = points.map((p) => view.locationToScreenPoint(p)), xs = at.map((p) => p.x), ys = at.map((p) => p.y);
    const [x1, x2, y1, y2] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const grow = Math.log2(Math.min((box.right - box.left) / Math.max(x2 - x1, 1), (box.bottom - box.top) / Math.max(y2 - y1, 1)));
    const off = { x: (x1 + x2 - box.left - box.right) / 2, y: (y1 + y2 - box.top - box.bottom) / 2 };
    const next = Math.min(maxZoom, zoom + Math.max(-2, Math.min(1, grow * 0.8)));
    if (Math.abs(next - zoom) < 0.01 && Math.hypot(off.x, off.y) < 3) break;
    center = view.screenPointToLocation(new maplibregl.Point(view.centerPoint.x + off.x, view.centerPoint.y + off.y));
    zoom = next;
  }
  map.easeTo({ center, zoom, padding: pad, duration: reduceMotion ? 0 : duration, essential: true });
}

function fitTrip() {
  if (mode !== "routes" || !pickedJourney()) return false;
  fitJourney();
  return true;
}

const tabs = document.querySelectorAll(".tab");
const BUILT = ["traffic", "routes", "explore"];

function showTab(id) {
  openPopup();
  tabs.forEach((tab) => {
    const on = tab.dataset.feature === id;
    tab.classList.toggle("on", on);
    if (on) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  });
  if (onlyKind && id !== "traffic") pickKind(null);
  setMode(id);
  if (!fitTrip()) centreMap();
}

tabs.forEach((tab) => tab.addEventListener("click", (event) => {
  event.preventDefault();
  const feature = FEATURES.find((f) => f.id === tab.dataset.feature);
  if (!BUILT.includes(feature.id)) return toast(`${feature.name} is coming soon. ${feature.blurb}`);
  history.replaceState(null, "", feature.id === "traffic" ? location.pathname : `#${feature.id}`);
  showTab(feature.id);
}));

addEventListener("DOMContentLoaded", () => {
  const asked = document.referrer.startsWith(`${location.origin}/about`) && performance.getEntriesByType("navigation")[0]?.type === "navigate";
  showTab((asked && { "#routes": "routes", "#explore": "explore" }[location.hash]) || "traffic");
  if (!asked && location.hash) history.replaceState(null, "", location.pathname);
});

const viewBtn = $("view-btn"), viewPanel = $("view-panel");
function openViews(open) {
  viewPanel.hidden = !open;
  viewBtn.setAttribute("aria-expanded", open);
}
viewBtn.addEventListener("click", () => openViews(viewPanel.hidden));
document.addEventListener("click", (e) => { if (!e.target.closest(".view-picker")) openViews(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") openViews(false); });

const VIEW_LAYERS = {
  traffic: ["traffic"], incidents: ["incident-"], streets: ["label-street", "label-poi"],
  places: ["label-district", "label-town", "label-country", "label-water", "city-dot", "capital-glow"],
  buildings: ["building-3d"], terrain: ["relief"],
};

const SLOWDOWN_BELOW = 0.7;
const SIDE_STREET_BELOW = 0.4;
const SIDE_STREETS = ["Local road", "Minor local road"];
function showSlowdownsOnly(on) {
  const limit = ["match", ["get", "road_type"], SIDE_STREETS, SIDE_STREET_BELOW, SLOWDOWN_BELOW];
  ["traffic-casing", "traffic-glow", "traffic"].forEach((id) => {
    if (map.getLayer(id)?.source !== "traffic") return;
    map.setFilter(id, on ? ["any", ["has", "road_closure"], ["<", ["get", "traffic_level"], limit]] : null);
  });
}

function applyView(view, on) {
  shown[view] = on;
  if (view === "slowdowns") return showSlowdownsOnly(on);
  if (view === "widgets") return document.body.classList.toggle("hide-widgets", !on);
  if (view === "scale") return document.body.classList.toggle("hide-scale", !on);
  if (exploring && (view === "traffic" || view === "incidents")) return;
  VIEW_LAYERS[view].forEach((prefix) => setLayers(prefix, on));
}

viewPanel.querySelectorAll("input").forEach((box) => {
  if (box.dataset.view in SAVED_VIEWS) box.checked = SAVED_VIEWS[box.dataset.view];
  box.addEventListener("change", () => {
    applyView(box.dataset.view, box.checked);
    if (box.dataset.view === "widgets") centreMap();
    SAVED_VIEWS[box.dataset.view] = box.checked;
    localStorage.setItem("flowfind-views", JSON.stringify(SAVED_VIEWS));
  });
});

function restoreViews() {
  viewPanel.querySelectorAll("input").forEach((box) => {
    if (!box.checked || box.dataset.view === "slowdowns") applyView(box.dataset.view, box.checked);
  });
}
["widgets", "scale"].forEach((view) => SAVED_VIEWS[view] === false && applyView(view, false));

const searchInput = $("search-input"), searchList = $("search-results");
let searchResults = [], searchPick = -1, searchTimer, searchToken = 0, resultsFor = "";

function showResults(results, message) {
  searchResults = results;
  searchPick = -1;
  searchList.innerHTML = message ? `<li class="search-empty">${esc(message)}</li>` : results.map((r, n) => `
    <li role="option" id="sr-${n}" data-n="${n}"><b>${esc(r.name)}</b><span>${esc(r.detail)}</span></li>`).join("");
  searchList.hidden = !message && !results.length;
  searchInput.setAttribute("aria-expanded", !searchList.hidden);
}

async function runSearch(query, typing = false) {
  const token = ++searchToken;
  resultsFor = query;
  const near = focus ? `&lat=${focus[0]}&lon=${focus[1]}` : "";
  try {
    const data = await (await fetch(`/api/search?q=${encodeURIComponent(query)}${near}`)).json();
    if (token !== searchToken || (typing && document.activeElement !== searchInput)) return;
    showResults(data.results, data.error || (data.results.length ? "" : "No places found. Try another spelling."));
  } catch {
    if (token === searchToken) showResults([], "Search is unavailable right now.");
  }
}

function choose(n) {
  const r = searchResults[n];
  if (!r) return;
  searchInput.value = r.name;
  showResults([]);
  searchInput.blur();
  spinning = false;

  if (r.bounds && r.zoom < 10) fitOpen(r.bounds, { maxZoom: r.zoom, duration: 3500 });
  else map.flyTo({ center: [r.lon, r.lat], zoom: Math.max(r.zoom, 13), duration: reduceMotion ? 0 : 3500, essential: true });
  if (r.zoom >= 10) loadArea(r.lat, r.lon);
}

function highlight(n) {
  searchPick = (n + searchResults.length) % searchResults.length;
  searchList.querySelectorAll("li[data-n]").forEach((li, i) => li.classList.toggle("on", i === searchPick));
  searchInput.setAttribute("aria-activedescendant", `sr-${searchPick}`);
}

searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  const query = searchInput.value.trim();
  if (query.length < 3) { searchToken++; return showResults([]); }
  searchTimer = setTimeout(() => runSearch(query, true), 350);
});
searchInput.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" && searchResults.length) { e.preventDefault(); highlight(searchPick + 1); }
  else if (e.key === "ArrowUp" && searchResults.length) { e.preventDefault(); highlight(searchPick - 1); }
  else if (e.key === "Escape") { showResults([]); searchInput.blur(); }
});
$("search").addEventListener("submit", async (e) => {
  e.preventDefault();
  const query = searchInput.value.trim();
  if (query.length < 2) return;
  clearTimeout(searchTimer);
  if (query !== resultsFor || !searchResults.length) await runSearch(query);
  if (searchResults.length) choose(Math.max(searchPick, 0));
});
searchList.addEventListener("mousedown", (e) => {
  const li = e.target.closest("li[data-n]");
  if (li) { e.preventDefault(); choose(+li.dataset.n); }
});
searchInput.addEventListener("blur", () => setTimeout(() => showResults([]), 150));
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.target.closest?.("input, textarea")) { e.preventDefault(); searchInput.focus(); }
});

$("zoom-in").onclick = () => { spinning = false; map.zoomIn(); };
$("zoom-out").onclick = () => { spinning = false; map.zoomOut(); };
$("locate").onclick = () => {
  askForCompass();
  glideNext = true;
  const here = userMarker?.getLngLat();
  if (here) goTo(here.lat, here.lng, true); else findUser();
};

function mark3D() {
  const on = map.getPitch() >= 10;
  $("tilt").setAttribute("aria-pressed", on);
  $("tilt").querySelector("span").textContent = on ? "3D" : "2D";
  $("tilt").setAttribute("aria-label", on ? "Switch to flat 2D view" : "Switch to 3D view");
}
$("tilt").onclick = () => {
  const to3D = map.getPitch() < 10;
  spinning = false;
  map.easeTo({ pitch: to3D ? 58 : 0, bearing: to3D ? -18 : 0, zoom: to3D ? Math.max(map.getZoom(), 15.5) : map.getZoom(),
               duration: reduceMotion ? 0 : 900 });
};
map.on("pitchend", mark3D);
map.on("load", mark3D);

function niceDistance(metres) {
  const power = 10 ** Math.floor(Math.log10(metres));
  return [5, 2, 1].map((n) => n * power).find((n) => n <= metres);
}
const showDistance = (m) => (m >= 1000 ? `${+(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km` : `${Math.round(m)} m`);
let altTimer, shownHeight = null, heightGoal = 0, heightFrame = null, lastStep = 0;
const LOG_LOW = Math.log(50), LOG_HIGH = Math.log(40000);

function countHeight() {
  shownHeight += (heightGoal - shownHeight) * 0.18;
  if (Math.abs(heightGoal - shownHeight) < heightGoal * 0.002) shownHeight = heightGoal;
  const h = shownHeight;
  $("alt-text").textContent = `≈ ${showDistance(h < 1000 ? Math.round(h / 10) * 10 : h)}`;
  const t = Math.min(1, Math.max(0, (Math.log(h) - LOG_LOW) / (LOG_HIGH - LOG_LOW)));
  $("alt-dot").style.bottom = `${t * 100}%`;
  heightFrame = shownHeight === heightGoal ? null : requestAnimationFrame(countHeight);
}

function updateAltimeter() {
  const zoom = map.getZoom();
  const alt = $("altimeter");
  if (zoom < 11) { alt.classList.remove("show"); return; }
  const lat = map.getCenter().lat;
  const metresPerPixel = (40075016 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
  heightGoal = 1.5 * map.getCanvas().clientHeight * metresPerPixel * Math.cos((map.getPitch() * Math.PI) / 180);
  if (shownHeight === null || !alt.classList.contains("show")) shownHeight = heightGoal;
  if (!heightFrame) heightFrame = requestAnimationFrame(countHeight);

  const step = niceDistance(metresPerPixel * 140);
  $("ruler").style.width = `${step / metresPerPixel}px`;
  if (step !== lastStep) {
    lastStep = step;
    $("scale-text").textContent = showDistance(step);
    $("ruler").classList.remove("swap");
    void $("ruler").offsetWidth;
    $("ruler").classList.add("swap");
  }
  alt.classList.add("show");
  clearTimeout(altTimer);
  altTimer = setTimeout(() => alt.classList.remove("show"), 2200);
}
map.on("zoom", updateAltimeter);
map.on("pitch", updateAltimeter);

setInterval(() => !document.hidden && loadTraffic(), REFRESH * 1000);
setInterval(() => focus && !document.hidden && loadWeather(), 10 * 60 * 1000);
let leftAt = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) leftAt = Date.now();
  else if (focus && Date.now() - leftAt > 60e3) { loadTraffic(); loadWeather(); loadNearby(); }
});
