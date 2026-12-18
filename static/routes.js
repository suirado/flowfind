let mode = "traffic";
let mapReady = false;
map.on("load", () => { mapReady = true; drawTrip(); });
const stops = { from: null, to: null };
let routes = [], picked = 0;
const routeMarkers = {};

const routeInputs = { from: $("route-from"), to: $("route-to") };
const suggest = $("route-suggest");
let suggestFor = null, suggestResults = [], suggestPick = -1, suggestTimer;

function setMode(next) {
  mode = next;
  const routing = next === "routes";
  document.body.classList.toggle("mode-routes", routing);
  document.querySelectorAll(".trip-ui").forEach((el) => (el.hidden = !routing));
  drawTrip();
  setExplore(next === "explore");
  Object.values(routeMarkers).forEach((m) => (m.getElement().hidden = !routing));
  if (routing && !stops.from && userMarker) {
    const at = userMarker.getLngLat();
    setStop("from", { lat: at.lat, lon: at.lng, name: "My location", isMe: true });
  }
  if (routing && !stops.from) routeInputs.from.focus();
  else if (routing && !stops.to) routeInputs.to.focus();
}

function routeData() {
  return {
    type: "FeatureCollection",

    features: routes.map((r, n) => ({
      type: "Feature", properties: { n, picked: n === picked },
      geometry: { type: "LineString", coordinates: r.points.map(([lat, lon]) => [lon, lat]) },
    })).sort((a, b) => a.properties.picked - b.properties.picked),
  };
}

function addRouteLayers() {
  if (map.getSource("routes")) return;
  map.addSource("routes", { type: "geojson", data: routeData() });
  const width = (k) => ["interpolate", ["linear"], ["zoom"], 10, 5 * k, 16, 11 * k];
  const PICKED = ["==", ["get", "picked"], true];

  const below = map.getLayer("building-3d") ? "building-3d" : undefined;
  [
    { id: "route-alt", filter: ["!", PICKED], paint: { "line-color": "#9aa3a8", "line-width": width(0.8), "line-opacity": 0.8 } },
    { id: "route-glow", filter: PICKED, paint: { "line-color": "#4fe0c8", "line-width": width(2.6), "line-opacity": 0.18, "line-blur": 6 } },
    { id: "route-casing", filter: PICKED, paint: { "line-color": "#04161a", "line-width": width(1.5) } },
    { id: "route-main", filter: PICKED, paint: { "line-color": "#4fe0c8", "line-width": width(1) } },
  ].forEach((l) => map.addLayer({ ...l, type: "line", source: "routes",
    layout: { "line-cap": "round", "line-join": "round" } }, below));
  map.on("click", "route-alt", (e) => pickRoute(e.features[0].properties.n));
  map.on("mouseenter", "route-alt", () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", "route-alt", () => (map.getCanvas().style.cursor = ""));
}

const TRAFFIC_LINES = ["traffic-casing", "traffic-glow", "traffic", "incident-line-minor", "incident-line-moderate", "incident-line-major"];
const DIM = 0.3;
const fullOpacity = {};

function dimTraffic(on) {
  TRAFFIC_LINES.filter((id) => map.getLayer(id)).forEach((id) => {
    if (!(id in fullOpacity)) fullOpacity[id] = map.getPaintProperty(id, "line-opacity") ?? 1;
    const full = fullOpacity[id];

    const zoomCurve = JSON.stringify(full).includes('"zoom"');
    map.setPaintProperty(id, "line-opacity", !on ? full : zoomCurve ? DIM : ["*", DIM, full]);
  });
}

function showRouteLayers(on) {
  addRouteLayers();
  dimTraffic(mode === "routes");
  ["route-alt", "route-glow", "route-casing", "route-main"].forEach((id) => map.setLayoutProperty(id, "visibility", on ? "visible" : "none"));
}

function drawTrip() {
  if (!mapReady) return;
  showRouteLayers(mode === "routes" && byRoad());
  map.getSource("routes").setData(routeData());
  drawRouteTimes();
  drawJourney();
}

let timeMarkers = [];
function drawRouteTimes() {
  timeMarkers.forEach((m) => m.remove());
  timeMarkers = [];
  if (mode !== "routes" || !byRoad() || routes.length < 2) return;
  const some = routes.map((r) => r.points.filter((_, n) => n % Math.ceil(r.points.length / 60) === 0));
  const gap = (a, b) => Math.hypot(a[0] - b[0], (a[1] - b[1]) * Math.cos(a[0] * Math.PI / 180));
  timeMarkers = routes.map((r, n) => {
    const others = some.filter((_, i) => i !== n).flat();
    const [lat, lon] = some[n].map((p) => [p, Math.min(...others.map((o) => gap(p, o)))]).reduce((a, b) => (b[1] > a[1] ? b : a))[0];
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = `route-pill${n === picked ? " on" : ""}`;
    pill.textContent = asDuration(r.minutes);
    pill.setAttribute("aria-label", `Take the road${r.via ? ` via ${r.via}` : ""}, ${asDuration(r.minutes)}`);
    pill.addEventListener("click", (e) => { e.stopPropagation(); pickRoute(n); });
    return new maplibregl.Marker({ element: pill }).setLngLat([lon, lat]).addTo(map);
  });
}

const MAN_PARTS = `
    <g class="m-leg m-leg-l"><rect x="9.2" y="26" width="4" height="9.5" rx="2"/></g>
    <g class="m-leg m-leg-r"><rect x="14.8" y="26" width="4" height="9.5" rx="2"/></g>
    <g class="m-arm m-arm-l"><rect x="3.6" y="16" width="4" height="9" rx="2" transform="rotate(16 5.6 17)"/></g>
    <g class="m-arm m-arm-r"><rect x="20.4" y="16" width="4" height="9" rx="2" transform="rotate(-16 22.4 17)"/></g>
    <rect x="7" y="14.5" width="14" height="14.5" rx="7"/><circle cx="14" cy="9" r="7.6"/>`;
const MAN_SVG = `<svg class="man" viewBox="0 0 28 38" aria-hidden="true" shape-rendering="geometricPrecision">
  <g class="m-line">${MAN_PARTS}</g>
  <g class="m-fill">${MAN_PARTS}</g>
  <circle class="m-shine" cx="10.6" cy="5.8" r="1.7"/>
  <circle class="m-eye" cx="11.4" cy="9.4" r="1.15"/><circle class="m-eye" cx="16.6" cy="9.4" r="1.15"/>
  <path class="m-smile" d="M12.2 12.3q1.8 1.3 3.6 0"/>
</svg>`;
let fallFrom = 0;

function setStop(which, place, keepText = false) {
  stops[which] = place;
  if (!keepText) routeInputs[which].value = place ? place.name : "";
  routeMarkers[which]?.remove();
  delete routeMarkers[which];

  if (place && !(place.isMe && userMarker)) {

    const pin = document.createElement("div");
    pin.className = which === "to" ? "route-man" : "route-pin is-from";
    pin.innerHTML = which === "to" ? `${MAN_SVG}<i class="dust dust-l"></i><i class="dust dust-r"></i>` : "";
    if (which === "to" && fallFrom && !reduceMotion) {

      pin.style.setProperty("--fall", `${fallFrom}px`);
      pin.classList.add("is-dropping");
      pin.querySelector(".man").addEventListener("animationend", (e) => {
        if (e.animationName === "man-fall") pin.classList.remove("is-dropping");
      });
    }
    fallFrom = 0;
    pin.setAttribute("aria-label", which === "from" ? "Start" : "Destination");
    const marker = new maplibregl.Marker({ element: pin, draggable: true, anchor: which === "to" ? "bottom" : "center" })
      .setLngLat([place.lon, place.lat]).addTo(map);
    marker.on("dragstart", () => pin.classList.add("is-held"));
    marker.on("dragend", () => {
      const at = marker.getLngLat();
      if (which === "to") fallFrom = 16;
      setStop(which, { lat: at.lat, lon: at.lng, name: "Pin on the map" });
    });
    routeMarkers[which] = marker;
  }
  planRoute();
}

let plannedFrom = null;
function moveStart(lat, lon) {
  if (!stops.from?.isMe) return;
  Object.assign(stops.from, { lat, lon });
  if (stops.to && plannedFrom && distanceKm(plannedFrom, [lat, lon]) > 0.15) planRoute();
}

function routeTo(place) {
  showTab("routes");
  history.replaceState(null, "", "#routes");
  setStop("to", place);
}

const walker = $("walker");
walker.innerHTML = MAN_SVG;
let ghost = null;
const HANG = 10;

function dropMan(x, y, from = 0) {
  const box = map.getContainer().getBoundingClientRect();
  const at = map.unproject([x - box.left, y - box.top]);
  fallFrom = from;
  setStop("to", { lat: at.lat, lon: at.lng, name: "Pin on the map" });
}

const swing = { angle: 0, speed: 0, push: 0, lastX: 0, frame: 0 };
function swingStep() {
  if (!ghost) return;
  swing.speed += (swing.push - swing.angle) * 0.12;
  swing.speed *= 0.82;
  swing.angle += swing.speed;
  swing.push *= 0.85;
  ghost.style.setProperty("--swing", `${swing.angle.toFixed(2)}deg`);
  swing.frame = requestAnimationFrame(swingStep);
}

walker.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  ghost = document.createElement("div");
  ghost.className = "walker-ghost";
  ghost.innerHTML = `<i class="ghost-target"></i><div class="ghost-hang">${MAN_SVG}</div>`;
  ghost.style.left = `${e.clientX}px`;
  ghost.style.top = `${e.clientY}px`;
  document.body.append(ghost);
  document.body.classList.add("is-dragging-man");
  Object.assign(swing, { angle: 0, speed: 0, push: 0, lastX: e.clientX });
  if (!reduceMotion) swingStep();
});
addEventListener("pointermove", (e) => {
  if (!ghost) return;
  ghost.style.left = `${e.clientX}px`;
  ghost.style.top = `${e.clientY}px`;
  swing.push = Math.max(-38, Math.min(38, swing.push - (e.clientX - swing.lastX) * 1.4));
  swing.lastX = e.clientX;
});
function letGo() {
  cancelAnimationFrame(swing.frame);
  ghost?.remove();
  ghost = null;
  document.body.classList.remove("is-dragging-man");
}
addEventListener("pointercancel", letGo);
addEventListener("pointerup", (e) => {
  if (!ghost) return;
  letGo();

  if (document.elementFromPoint(e.clientX, e.clientY)?.closest(".maplibregl-canvas-container")) dropMan(e.clientX, e.clientY, HANG);
});

walker.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  const box = map.getContainer().getBoundingClientRect();
  dropMan(box.left + box.width / 2, box.top + box.height / 2, 90);
});

$("route-clear").addEventListener("click", () => {
  showSuggestions("to", []);
  if (whenTime.value) $("when-now").click();
  const me = stops.from?.isMe ? stops.from : null;
  stops.to = null;
  setStop("from", me);
  setStop("to", null);
  (me ? routeInputs.to : routeInputs.from).focus();
});

$("route-swap").addEventListener("click", () => {
  const { from, to } = stops;
  stops.from = null; stops.to = null;
  routeMarkers.from?.remove(); routeMarkers.to?.remove();
  delete routeMarkers.from; delete routeMarkers.to;
  if (to) setStop("from", to); else routeInputs.from.value = "";
  if (from) setStop("to", from); else routeInputs.to.value = "";
});

$("route-me").addEventListener("click", () => {
  if (userMarker) {
    const at = userMarker.getLngLat();
    return setStop("from", { lat: at.lat, lon: at.lng, name: "My location", isMe: true });
  }
  if (!navigator.geolocation) return toast("This browser can't share a location.");
  navigator.geolocation.getCurrentPosition(
    (pos) => setStop("from", { lat: pos.coords.latitude, lon: pos.coords.longitude, name: "My location" }),
    () => toast("Your location couldn't be found. Search for the start instead."),
    { enableHighAccuracy: true, timeout: 12000 },
  );
});

map.on("click", (e) => {
  if (mode !== "routes") return;
  const layers = ["incident-pin", "incident-cluster", "route-alt"].filter((id) => map.getLayer(id));
  if (map.queryRenderedFeatures(e.point, { layers }).length) return;
  const which = !stops.from ? "from" : !stops.to ? "to" : null;
  if (!which) return;
  setStop(which, { lat: e.lngLat.lat, lon: e.lngLat.lng, name: "Pin on the map" });
});

function showSuggestions(which, results, message) {
  suggestFor = which;
  suggestResults = results;
  suggestPick = -1;
  suggest.innerHTML = message ? `<li class="search-empty">${esc(message)}</li>` : results.map((r, n) =>
    `<li role="option" data-n="${n}"><b>${esc(r.name)}</b><span>${esc(r.detail)}</span></li>`).join("");
  suggest.hidden = !message && !results.length;
}

Object.entries(routeInputs).forEach(([which, input]) => {
  input.addEventListener("input", () => {
    clearTimeout(suggestTimer);
    const query = input.value.trim();

    if (stops[which] && input.value !== stops[which].name) setStop(which, null, true);
    if (query.length < 3) return showSuggestions(which, []);
    suggestTimer = setTimeout(look, 300);
  });
  async function look() {
    const query = input.value.trim(), near = focus ? `&lat=${focus[0]}&lon=${focus[1]}` : "";
    try {
      const data = await (await fetch(`/api/search?q=${encodeURIComponent(query)}${near}`)).json();
      if (input.value.trim() !== query || stops[which] || document.activeElement !== input) return;
      showSuggestions(which, data.results, data.error || (data.results.length ? "" : "No places found."));
    } catch {
      showSuggestions(which, [], "Search is unavailable right now.");
    }
  }
  input.addEventListener("keydown", async (e) => {

    if (e.key === "Enter" && !stops[which] && input.value.trim().length >= 2 && (suggest.hidden || suggestFor !== which)) {
      e.preventDefault();
      clearTimeout(suggestTimer);
      await look();
      return suggestFor === which && takeSuggestion(0);
    }
    if (suggestFor !== which || !suggestResults.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      suggestPick = (suggestPick + (e.key === "ArrowDown" ? 1 : -1) + suggestResults.length) % suggestResults.length;
      suggest.querySelectorAll("li[data-n]").forEach((li, i) => li.classList.toggle("on", i === suggestPick));
    } else if (e.key === "Enter") {
      e.preventDefault();
      takeSuggestion(Math.max(suggestPick, 0));
    } else if (e.key === "Escape") {
      showSuggestions(which, []);
    }
  });
  input.addEventListener("blur", () => setTimeout(() => showSuggestions(which, []), 150));
});

function takeSuggestion(n) {
  const r = suggestResults[n];
  if (!r) return;
  const which = suggestFor;
  showSuggestions(which, []);
  setStop(which, { lat: r.lat, lon: r.lon, name: r.name });
  if (which === "from" && !stops.to) routeInputs.to.focus();
}
suggest.addEventListener("mousedown", (e) => {
  const li = e.target.closest("li[data-n]");
  if (li) { e.preventDefault(); takeSuggestion(+li.dataset.n); }
});
$("route-form").addEventListener("submit", (e) => e.preventDefault());

let planToken = 0, roadsAnswer = null;
function planRoute() {
  const { from, to } = stops;
  $("route-hint").textContent = to ? "Drag him somewhere else to change where you're going."
    : "Drag the little man onto the map to where you're going.";
  $("route-clear").hidden = !to && (!from || from.isMe);
  if (from && to) plannedFrom = [from.lat, from.lon];
  routes = [];
  picked = 0;
  findWays(++planToken);
}

async function findRoads(token, query) {
  const response = await fetch(`/api/route?${query}`);
  const data = await response.json();
  if (token !== planToken || !response.ok) return;
  roadsAnswer = data;
  routes = data.routes;
  tripWeather = data.weather;
}

function showRoutes() {
  $("route-list").innerHTML = routes.map((r, n) => {
    const slow = r.traffic_min >= Math.max(3, r.minutes * 0.25);
    const tags = (r.tags.length ? r.tags : ["Alternative"]).map((t) => `<i>${esc(t)}</i>`).join("");
    return `<li><button type="button" class="route-card${n === picked ? " on" : ""}" data-n="${n}" aria-pressed="${n === picked}">
      <span class="route-tags">${tags}</span>
      <span class="route-time"><b class="figure">${bigDuration(r.minutes)}</b></span>
      <span class="route-meta">${r.km} km${r.via ? ` via ${esc(r.via)}` : ""}</span>
      <span class="route-traffic${slow ? " is-slow" : ""}">${r.traffic_min > 0 ? `+${r.traffic_min} min from traffic` : "No traffic delay"},
        ${r.issues.length ? `${r.issues.length} hold-up${r.issues.length > 1 ? "s" : ""}` : "clear"}</span>
    </button></li>`;
  }).join("");
  $("route-advice").innerHTML = roadsAnswer.advice.map((a) => `<li>${esc(a)}</li>`).join("");
  $("route-source").textContent = roadsAnswer.source === "osm" ? "Routes from OpenStreetMap, timed with live TomTom traffic."
    : whenTime.value ? "Routes from TomTom, timed with its traffic forecast." : "Routes and times from TomTom, with live traffic.";
}

$("route-list").addEventListener("click", (e) => {
  const card = e.target.closest(".route-card");
  if (card) pickRoute(+card.dataset.n);
});

function pickRoute(n) {
  picked = n;
  timeRoads();
  listWays();
  showJourney();
  drawTrip();
}

function showRoad() {
  const on = byRoad();
  document.querySelectorAll(".route-trip").forEach((el) => (el.hidden = !on));
  if (!on) return;
  showRoutes();
  showRisks();
  showTrip();
}

let tripWeather = null;

async function showLeave(route) {
  const list = $("rl-chart"), text = $("rl-text");
  if (!route.leave) {
    list.innerHTML = [0, 15, 30, 45, 60, 90].map((t) =>
      `<li class="is-waiting"><b>–</b><i style="--h:40%"></i><span>${t ? `+${t}` : whenTime.value ? "Then" : "Now"}</span></li>`).join("");
    text.textContent = "Asking TomTom for the forecast…";
    const { from, to } = stops;
    try {
      const query = new URLSearchParams({ from: `${from.lat},${from.lon}`, to: `${to.lat},${to.lon}`, n: routes.indexOf(route), ...(tripAt ? { at: tripAt } : {}) });
      const response = await fetch(`/api/route/leave?${query}`);
      if (!response.ok) throw new Error();
      route.leave = (await response.json()).times;
    } catch {  }
    if (routes[picked] !== route) return;
  }
  if (!route.leave?.length) {
    list.innerHTML = "";
    text.textContent = "No traffic forecast for this route right now.";
    return;
  }
  const longest = Math.max(...route.leave.map((t) => t.minutes));
  list.innerHTML = route.leave.map((t) => `
    <li class="${t.best ? "is-best" : ""}" aria-label="Leave ${t.in_min ? `in ${t.in_min} min` : "now"}: ${t.minutes} min">
      <b>${t.minutes}</b>
      <i style="--h:${Math.round((t.minutes / longest) * 100)}%"></i>
      <span>${t.in_min ? `+${t.in_min}` : whenTime.value ? "Then" : "Now"}</span>
    </li>`).join("");
  const best = route.leave.find((t) => t.best), now = route.leave[0];
  const worst = route.leave.reduce((a, b) => (b.minutes > a.minutes ? b : a));
  text.textContent = (now.minutes - best.minutes >= 2 ? `Leave ${best.in_min} min later to save about ${now.minutes - best.minutes} min.`
    : worst.minutes - now.minutes >= 2 ? `Don't wait: ${worst.in_min} min later it takes about ${worst.minutes - now.minutes} min longer.`
    : "About the same if you leave any time in the next 90 min.") + " TomTom traffic forecast.";
}

function showTrip() {
  const route = routes[picked];
  showLeave(route);

  const parts = [["drive", "Driving", "#c9cdd1"], ["traffic", "Traffic", "#ff8a2a"], ["weather", "Weather", "#5aa9f0"]]
    .filter(([key]) => route.breakdown[key] > 0);
  $("rs-bar").innerHTML = parts.map(([key, , color]) =>
    `<i style="flex:${route.breakdown[key]};background:${color}"></i>`).join("");
  $("rs-legend").innerHTML = parts.map(([key, name, color]) =>
    `<li><i style="background:${color}"></i>${name}<b>${route.breakdown[key]} min</b></li>`).join("");

  const { start, end } = tripWeather || {};
  $("rw-row").innerHTML = [start, end].map((w, n) => w ? `
    <span class="way-end"><svg viewBox="0 0 24 24">${w.icon_svg}</svg><b>${w.temperature}°</b><small>${n ? "There" : "Here"}</small></span>` : "")
    .join(`<span class="way-arrow" aria-hidden="true">→</span>`);
  document.querySelector(".t-way").hidden = !end;
  const { end: arrives, legs } = roadTrip(route), arrive = at(arrives, legs[0].to.tz);
  $("rw-text").textContent = !end ? "" :
    !["None", "Low"].includes(end.ice) ? `Ice risk ${end.ice.toLowerCase()} on arrival.` :
    end.sun?.day && arrive > end.sunset ? `You arrive after sunset (${end.sunset}).` : end.condition;
}

const TRIPS_KEY = "flowfind-trips";
const savedTrips = () => stored(TRIPS_KEY, []);

function nowAt(stop) {
  if (!stop.isMe) return stop;
  const me = userMarker?.getLngLat();
  return me ? { ...stop, lat: me.lat, lon: me.lng } : { lat: stop.lat, lon: stop.lon, name: "Your earlier location" };
}

function remember() {
  const trip = { from: stops.from, to: stops.to };
  const same = (t) => t.from.name === trip.from.name && t.to.name === trip.to.name;
  localStorage.setItem(TRIPS_KEY, JSON.stringify([trip, ...savedTrips().filter((t) => !same(t))].slice(0, 4)));
  showRecent();
}

function showRecent() {
  const trips = savedTrips();
  $("route-recent").hidden = !trips.length;
  $("recent-list").innerHTML = trips.map((t, n) => `
    <li><button type="button" data-n="${n}">
      <span class="recent-dots" aria-hidden="true"><i class="is-from"></i><i class="is-to"></i></span>
      <span class="recent-text"><b>${esc(t.to.name)}</b><span>from ${esc(t.from.name)}</span></span>
    </button></li>`).join("");
}

$("recent-list").addEventListener("click", (e) => {
  const button = e.target.closest("button[data-n]");
  if (!button) return;
  const trip = savedTrips()[+button.dataset.n];
  stops.from = null; stops.to = null;
  setStop("from", nowAt(trip.from));
  setStop("to", nowAt(trip.to));
});
showRecent();

function showRisks() {
  const route = routes[picked];
  const list = $("risk-list");
  const serious = route.issues.filter((i) => i.kind === "closure" || i.icon === "accident");
  const lost = route.issues.reduce((sum, i) => sum + (i.delay_min || 0), 0);
  $("risk-summary").textContent = !route.issues.length
    ? "Nothing reported on this route right now."
    : serious.length
      ? `${serious.length} serious problem${serious.length > 1 ? "s" : ""} on the way. Consider another route.`
      : `${route.issues.length} hold-up${route.issues.length > 1 ? "s" : ""}, ${lost ? `about +${lost} min in total` : "no delay reported"}.`;
  $("risk-summary").classList.toggle("is-serious", serious.length > 0);
  list.innerHTML = route.issues.map((i, n) => {
    const icon = ICONS[i.icon] || ICONS[i.kind] || ICONS.hazard;
    return `<li><button type="button" data-n="${n}" class="sev-${esc(i.severity)}${i.kind === "closure" || i.icon === "accident" ? " is-big" : ""}">
      <span class="inc-kind"><svg viewBox="0 0 24 24">${icon}</svg></span>
      <span class="inc-text"><b>${esc(i.name)}</b><span>${i.at_km !== null && i.at_km !== undefined ? `after ${i.at_km} km` : ""}${i.where ? ` · ${esc(i.where)}` : ""}</span></span>
      ${i.delay_min ? `<span class="inc-delay">+${i.delay_min} min</span>` : ""}
    </button></li>`;
  }).join("");
}

$("risk-list").addEventListener("click", (e) => {
  const button = e.target.closest("button[data-n]");
  if (!button) return;
  const [lat, lon] = routes[picked].issues[+button.dataset.n].point;
  map.flyTo({ center: [lon, lat], zoom: 16, duration: reduceMotion ? 0 : 1200, essential: true });
});
