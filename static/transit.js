let ways = [], answer = null, waiting = false;
let chosenWay = null, pickedTrip = 0;
let tripAt = "", tripLeaves = "";

const currentWay = () => ["drive", "quickest"].reduce((found, id) => found || ways.find((w) => w.id === id || (id === "quickest" && w.quickest)),
  ways.find((w) => w.id === chosenWay)) || ways[0];
const pickedJourney = () => currentWay()?.journeys[pickedTrip];
const byRoad = () => ["drive", "taxi"].includes(currentWay()?.id) && routes.length > 0;

const WAY_ICONS = {
  train: '<rect x="6" y="3" width="12" height="14" rx="3"/><path d="M6 11h12M9 21l1.5-4M15 21l-1.5-4M9.5 14h.01M14.5 14h.01"/>',
  metro: '<rect x="5.5" y="4" width="13" height="13" rx="5"/><path d="M5.5 11h13M8.5 20.5l1.5-3.5M15.5 20.5L14 17M9.5 14h.01M14.5 14h.01"/>',
  tram: '<rect x="7" y="6" width="10" height="12" rx="2.5"/><path d="M7 12h10M12 6V3M9 3h6M9 21l1-3M15 21l-1-3"/>',
  bus: '<rect x="4.5" y="4" width="15" height="13" rx="2.5"/><path d="M4.5 11h15M8 17v2.5M16 17v2.5M8 14h.01M16 14h.01"/>',
  coach: '<path d="M3 16V8a2 2 0 0 1 2-2h13a3 3 0 0 1 3 3v7h-2.5M14 16H9.5M5 16H3M3 11.5h18M9 6v5.5M15 6v5.5"/><circle cx="7.2" cy="16.5" r="1.9"/><circle cx="16.3" cy="16.5" r="1.9"/>',
  ferry: '<path d="M4 13l8-3 8 3-2 5H6l-2-5zM7 11.5V7h10v4.5M12 7V4M3 21c1.5-1 3-1 4.5 0s3 1 4.5 0 3-1 4.5 0 3 1 4.5 0"/>',
  fly: '<path d="M12 3c.8 0 1.3 1 1.3 2.5v4l7.2 4.3v1.7l-7.2-2.2v4.2l2 1.5v1.3L12 19.5l-3.3.8V19l2-1.5v-4.2L3.5 15.5v-1.7l7.2-4.3v-4C10.7 4 11.2 3 12 3z"/>',
  drive: '<path d="M4 16v-3.5l2-5A2 2 0 0 1 7.9 6h8.2A2 2 0 0 1 18 7.5l2 5V16M4 12.5h16M4 16h16v2.5h-2.5V16M6.5 16v2.5H4V16"/>',
  taxi: '<path d="M4 17v-3.5l2-4A2 2 0 0 1 7.9 8h8.2A2 2 0 0 1 18 9.5l2 4V17M4 13.5h16M4 17h16v2.5h-2.5V17M6.5 17v2.5H4V17M10 8V5h4v3"/>',
  bike: '<circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="M6 16l3.5-7h5L18 16M9.5 9l3.5 7H6M14.5 9L14 6.5h2.5M8 9h3"/>',
  walk: '<circle cx="13" cy="4.5" r="1.7"/><path d="M9 21l2.5-6-1.5-2.5 1-5 3 1.5 3 1M11 7.5L7.5 10v3M11.5 15l3 2.5 1 3.5"/>',
};
const wayIcon = (kind) => `<svg viewBox="0 0 24 24" aria-hidden="true">${WAY_ICONS[kind] || WAY_ICONS.bus}</svg>`;

const zoned = (tz) => (tz ? { timeZone: tz } : {});
const at = (iso, tz) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false, ...zoned(tz) });
const dayOf = (iso, tz) => new Date(iso).toLocaleDateString("en-GB", { weekday: "short", ...zoned(tz) });
const zoneOf = (journey) => ({ start: journey.legs[0].from.tz, end: journey.legs.at(-1).to.tz });
const asDuration = (min) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`);
const bigDuration = (min) => (min < 60 ? `${min}<small> min</small>`
  : `${Math.floor(min / 60)}<small> h${min % 60 ? " " : ""}</small>${min % 60 ? `${min % 60}<small> min</small>` : ""}`);
const isLater = (iso, tz) => dayOf(iso, tz) !== dayOf(new Date().toISOString(), tz) || new Date(iso) - Date.now() > 6 * 864e5;
const withDay = (iso, tz) => `${isLater(iso, tz) ? `${dayOf(iso, tz)} ` : ""}${at(iso, tz)}`;
const changesOf = (j) => (j.changes ? `${j.changes} change${j.changes > 1 ? "s" : ""}` : "direct");

const whenTime = { value: "" };
let calMonth = "", calTimer = 0, startZone = { key: "", tz: "" };
const pad2 = (n) => String(n).padStart(2, "0");
const utcDay = (day) => new Date(`${day}T00:00Z`);
const moveDay = (day, by) => new Date(+utcDay(day) + by * 864e5).toISOString().slice(0, 10);
const nowThere = (plusMin = 0) => new Date(Date.now() + plusMin * 6e4).toLocaleString("sv-SE", zoned(startZone.tz)).slice(0, 16).replace(" ", "T");

async function findZone() {
  const from = stops.from || (focus && { lat: focus[0], lon: focus[1] });
  if (!from) return;
  const key = `${from.lat.toFixed(1)},${from.lon.toFixed(1)}`;
  if (key === startZone.key) return;
  const { tz } = await fetch(`/api/zone?lat=${from.lat}&lon=${from.lon}`).then((r) => r.json()).catch(() => ({}));
  if (tz) startZone = { key, tz };
}
function inUtc(local) {
  if (!startZone.tz) return new Date(local).toISOString();
  const guess = new Date(`${local}Z`);
  const there = new Date(`${guess.toLocaleString("sv-SE", zoned(startZone.tz)).replace(" ", "T")}Z`);
  return new Date(2 * guess - there).toISOString();
}

function drawCalendar() {
  const [day, time] = whenTime.value.split("T"), today = nowThere().slice(0, 10);
  const first = `${calMonth}-01`, lead = (utcDay(first).getUTCDay() + 6) % 7;
  $("cal-month").textContent = utcDay(first).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  $("cal-prev").disabled = calMonth <= today.slice(0, 7);
  $("cal-grid").innerHTML = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => `<span aria-hidden="true">${d}</span>`).join("")
    + Array.from({ length: 42 }, (_, n) => moveDay(first, n - lead)).map((d, n) => d.slice(0, 7) !== calMonth ? (n < 35 || lead > 4 ? "<i></i>" : "")
      : `<button type="button" data-day="${d}" aria-pressed="${d === day}" class="${d === today ? "is-today" : ""}" ${d < today ? "disabled" : ""}
          aria-label="${utcDay(d).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })}">${+d.slice(8)}</button>`).join("");
  if (document.activeElement !== $("cal-clock")) $("cal-clock").value = time;
  $("when-later").textContent = `${utcDay(day).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}, ${time}`;
  document.querySelectorAll("#cal-quick button").forEach((b) => b.setAttribute("aria-pressed", b.textContent === time));
}
function setWhen(value) {
  whenTime.value = value < nowThere() ? nowThere() : value;
  calMonth = whenTime.value.slice(0, 7);
  drawCalendar();
  clearTimeout(calTimer);
  calTimer = setTimeout(planRoute, 700);
}
function openCalendar(open) {
  $("cal").hidden = !open;
  $("when-later").setAttribute("aria-expanded", open);
}
$("when-now").addEventListener("click", () => {
  openCalendar(false);
  $("when-now").setAttribute("aria-pressed", true);
  $("when-later").setAttribute("aria-pressed", false);
  $("when-later").textContent = "Pick a time";
  if (!whenTime.value) return;
  whenTime.value = "";
  clearTimeout(calTimer);
  planRoute();
});
$("when-later").addEventListener("click", async () => {
  if (whenTime.value) return openCalendar($("cal").hidden);
  await findZone();
  $("when-now").setAttribute("aria-pressed", false);
  $("when-later").setAttribute("aria-pressed", true);
  const soon = nowThere(60);
  setWhen(`${soon.slice(0, 14)}${pad2(Math.floor(+soon.slice(14) / 15) * 15)}`);
  openCalendar(true);
});
$("cal-done").addEventListener("click", () => { openCalendar(false); $("when-later").focus(); });
$("cal-grid").addEventListener("click", (e) => {
  const day = e.target.closest("button")?.dataset.day;
  if (!day) return;
  setWhen(`${day}T${whenTime.value.slice(11)}`);
  $("cal-grid").querySelector(`[data-day="${day}"]`)?.focus();
});
$("cal-grid").addEventListener("keydown", (e) => {
  const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key], day = e.target.dataset.day;
  if (!by || !day) return;
  e.preventDefault();
  const next = moveDay(day, by);
  if (next < nowThere().slice(0, 10)) return;
  if (next.slice(0, 7) !== calMonth) { calMonth = next.slice(0, 7); drawCalendar(); }
  $("cal-grid").querySelector(`[data-day="${next}"]`)?.focus();
});
const turnMonth = (by) => {
  const [y, m] = calMonth.split("-").map(Number);
  calMonth = new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
  drawCalendar();
};
$("cal-prev").addEventListener("click", () => turnMonth(-1));
$("cal-next").addEventListener("click", () => turnMonth(1));
const moveTime = (by) => setWhen(new Date(+new Date(`${whenTime.value}Z`) + by * 6e4).toISOString().slice(0, 16));
$("cal-less").addEventListener("click", () => moveTime(-15));
$("cal-more").addEventListener("click", () => moveTime(15));
$("cal-quick").addEventListener("click", (e) => e.target.closest("button") && setWhen(`${whenTime.value.slice(0, 11)}${e.target.textContent}`));
$("cal-clock").addEventListener("keydown", (e) => e.key === "Enter" && e.target.blur());
$("cal-clock").addEventListener("blur", (e) => {
  const digits = e.target.value.replace(/\D/g, ""), h = digits.length > 2 ? digits.slice(0, -2) : digits, m = digits.length > 2 ? digits.slice(-2) : "0";
  if (digits && +h < 24 && +m < 60) setWhen(`${whenTime.value.slice(0, 11)}${pad2(+h)}:${pad2(+m)}`);
  else drawCalendar();
});

async function findWays(token) {
  const { from, to } = stops, here = () => token === planToken;
  ways = [];
  answer = null;
  chosenWay = null;
  pickedTrip = 0;
  waiting = Boolean(from && to);
  $("also").hidden = true;
  $("ways").hidden = !waiting;
  listWays();
  showJourney();
  drawTrip();
  if (!waiting) return;
  await new Promise((done) => setTimeout(done, 300));
  if (here()) await findZone();
  if (!here()) return;
  tripAt = whenTime.value ? inUtc(whenTime.value) : "";
  tripLeaves = tripAt || new Date().toISOString();
  const query = new URLSearchParams({ from: `${from.lat},${from.lon}`, to: `${to.lat},${to.lon}`, ...(tripAt ? { at: tripAt } : {}) });
  const show = () => here() && showWays();
  await Promise.all([
    findRoads(token, query).then(show).catch(() => {}),
    fetch(`/api/transit?${query}`).then(async (r) => [r.ok, await r.json()]).then(([ok, data]) => {
      if (!here()) return;
      if (!ok) return toast(data.error);
      answer = data;
      show();
    }).catch(() => {}),
  ]);
  if (!here()) return;
  waiting = false;
  showWays();
  if (ways.length) remember();
}

function roadTrip(route) {
  const ends = new Date(+new Date(tripLeaves) + route.minutes * 6e4).toISOString(), tz = roadsAnswer.zones[0] || startZone.tz, tzEnd = roadsAnswer.zones[1] || tz;
  const stop = (s, time, zone) => ({ name: s.name, time, tz: zone, point: [s.lat, s.lon] });
  return { start: tripLeaves, end: ends, minutes: route.minutes, changes: 0, legs: [{ kind: "drive", line: "", minutes: route.minutes, km: route.km,
    traffic_min: route.traffic_min, points: route.points, from: stop(stops.from, tripLeaves, tz), to: stop(stops.to, ends, tzEnd) }] };
}
function timeRoads() {
  ways.filter((w) => w.id === "drive" || w.id === "taxi").forEach((w) => (w.journeys = [roadTrip(routes[picked])]));
  tagQuickest();
}

const shortest = (w) => Math.min(...w.journeys.map((j) => j.minutes));
function tagQuickest() {

  const best = Math.min(...ways.filter((w) => !w.estimate).map(shortest));
  ways.forEach((w) => (w.quickest = !w.estimate && !waiting && ways.length > 1 && shortest(w) === best));
}
function showWays() {
  const before = pickedJourney(), road = routes[picked];
  ways = [
    ...(road ? [{ id: "drive", kind: "drive", title: "Drive", links: [], journeys: [roadTrip(road)] }] : []),
    ...(road && road.km < 80 ? [{ id: "taxi", kind: "taxi", title: "Taxi, Bolt or Uber", links: [], journeys: [roadTrip(road)] }] : []),
    ...(answer?.ways || []),
  ].sort((a, b) => shortest(a) - shortest(b));
  tagQuickest();
  listWays();
  showJourney();
  drawTrip();
  const now = pickedJourney();
  if (now && JSON.stringify(before?.legs[0].from) + before?.minutes !== JSON.stringify(now.legs[0].from) + now.minutes) fitTrip();
}

function describe(way) {
  const j = way.journeys[0], leg = j.legs[0], zone = zoneOf(j);
  if (way.kind === "fly") return `${j.main.line}, estimated`;
  if (way.kind === "taxi") return `${leg.km} km, then add the wait for a car`;
  if (way.kind === "drive") return `${leg.km} km, ${leg.traffic_min ? `+${leg.traffic_min} min from traffic` : "no traffic delay"}`;
  if (way.kind === "bike" || way.kind === "walk") return `${leg.km} km`;
  return `${withDay(j.start, zone.start)} to ${withDay(j.end, zone.end)}, ${changesOf(j)}`;
}

const money = (p) => `${Number.isInteger(p.amount) ? p.amount : p.amount.toFixed(2)} ${p.currency === "RON" ? "lei" : p.currency}`;
const priceOf = (w, trip = 0) => (w.kind === "walk" || w.kind === "bike" ? "Free" : w.journeys[trip]?.price ? money(w.journeys[trip].price) : "");

function listWays() {
  const note = waiting ? (ways.length ? answer ? "Still checking the roads…" : "Still checking trains, buses and flights…" : "Looking up every way to get there…")
    : !ways.length ? "No way there was found. Try another place or time."
    : answer && answer.timetables ? "" : "Some timetables didn't answer, so trains or buses may be missing. Try again in a minute.";
  $("way-list").innerHTML = ways.map((w) => `<li><button type="button" class="way-card" data-id="${esc(w.id)}">
      ${wayIcon(w.kind)}
      <span class="way-text"><b>${esc(w.title)}${w.quickest ? "<em>Quickest</em>" : ""}</b><span>${esc(describe(w))}</span></span>
      <b class="figure">${w.estimate ? "≈ " : ""}${bigDuration(w.journeys[0].minutes)}${priceOf(w) ? `<small class="way-price">${esc(priceOf(w))}</small>` : ""}</b>
    </button></li>`).join("") + (note ? `<li class="route-wait${waiting ? " is-busy" : ""}">${note}</li>` : "");
  $("way-source").hidden = !ways.length;
  $("also").hidden = !answer?.also.length;
  $("also-list").innerHTML = (answer?.also || []).map((a) =>
    `<li><a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.label)}<span>${esc(a.note)}</span></a></li>`).join("");
  const on = currentWay()?.id;
  document.querySelectorAll(".way-card").forEach((c) => {
    c.classList.toggle("on", c.dataset.id === on);
    c.setAttribute("aria-pressed", c.dataset.id === on);
  });
}

function pick(id, trip = 0) {
  chosenWay = id;
  pickedTrip = trip;
  listWays();
  showJourney();
  drawTrip();
  fitTrip();
}
$("way-list").addEventListener("click", (e) => {
  const card = e.target.closest(".way-card");
  if (card) pick(card.dataset.id);
});

const RIDE_NAMES = { train: "Train", metro: "Metro", tram: "Tram", bus: "Bus", coach: "Coach", ferry: "Ferry" };
const OWN_WORDS = { walk: "Walk", drive: "Drive", taxi: "Taxi", bike: "Cycle" };

function stepHtml(leg, n, next, way) {
  const own = OWN_WORDS[leg.kind];
  const place = n === 0 ? stops.from.name : leg.from.name;
  const notes = [];
  if (own) {
    notes.push(`${way.kind === "taxi" ? "Ride" : own} ${asDuration(leg.minutes)}${leg.km ? `, ${leg.km} km` : ""}${leg.traffic_min ? `, +${leg.traffic_min} min from traffic` : ""}`);
  } else if (leg.kind === "fly") {
    notes.push(`Be there about ${asDuration(leg.before)} before`, `About ${asDuration(leg.minutes)} in the air, ${leg.km} km`,
               `About ${leg.after} min to leave the airport`);
  } else {
    if (leg.towards) notes.push(`Towards ${esc(leg.towards)}`);
    notes.push(`${leg.stops} stop${leg.stops > 1 ? "s" : ""}, ${asDuration(leg.minutes)}${leg.operator ? `, ${esc(leg.operator)}` : ""}`);
    if (leg.from.track) notes.push(`Platform ${esc(leg.from.track)}`);
    if (leg.live) notes.push(`<em>Live: ${leg.late > 0 ? `${leg.late} min late` : "on time"}</em>`);
  }
  const wait = next?.from.time && leg.to.time ? Math.round((new Date(next.from.time) - new Date(leg.to.time)) / 6e4) : 0;
  if (wait >= 5) notes.push(`Then wait ${asDuration(wait)}`);
  const badge = own ? "" : `<span class="step-ride"><span class="step-badge">${wayIcon(leg.kind)}${
    esc(leg.kind === "fly" ? leg.line : `${RIDE_NAMES[leg.kind] || "Ride"} ${leg.line}`)}</span></span>`;
  return `<li class="is-${leg.kind}"><button type="button" data-n="${n}" title="Show this part on the map">
    <span class="step-time">${leg.from.time ? at(leg.from.time, leg.from.tz) : ""}</span><span class="step-line"></span>
    <span class="step-what"><span>${esc(place)}</span>${badge}${notes.map((t) => `<span class="step-note">${t}</span>`).join("")}</span>
  </button></li>`;
}

function showJourney() {
  const way = currentWay(), j = pickedJourney();
  showRoad();
  $("jn-body").hidden = !j;
  $("jn-empty").hidden = Boolean(j);
  $("jn-title").textContent = j ? way.title : "Your journey";
  if (!j) { $("jn-empty").textContent = waiting ? "Looking up every way to get there…" : stops.to && !stops.from
    ? "Now choose where you start: type a place, click the map, or use your location." : "Choose where you are going to see every way to get there."; return; }
  const zone = zoneOf(j), last = j.legs.at(-1);
  $("jn-figure").innerHTML = j.start ? `${at(j.start, zone.start)}<small> to </small>${at(j.end, zone.end)}` : `≈ ${bigDuration(j.minutes)}`;
  $("jn-sum").textContent = !j.start ? "Door to door, estimated" : [
    isLater(j.start, zone.start) && new Date(j.start).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", ...zoned(zone.start) }),
    asDuration(j.minutes), !OWN_WORDS[way.kind] && changesOf(j), j.price && `${money(j.price)} a ticket`,
    dayOf(j.start, zone.start) !== dayOf(j.end, zone.end) && `arrives ${dayOf(j.end, zone.end)}`].filter(Boolean).join(", ");
  $("jn-departures").innerHTML = way.journeys.length < 2 ? "" : way.journeys.map((t, n) =>
    `<button type="button" data-n="${n}" aria-pressed="${n === pickedTrip}">${withDay(t.start, zoneOf(t).start)}</button>`).join("");
  $("jn-steps").innerHTML = j.legs.map((leg, n) => stepHtml(leg, n, j.legs[n + 1], way)).join("") +
    `<li class="is-end"><button type="button" tabindex="-1"><span class="step-time">${last.to.time ? at(last.to.time, last.to.tz) : ""}</span>
      <span class="step-line"></span><span class="step-what">${esc(stops.to.name)}</span></button></li>`;
  showExtra(way, j);
}

function insteadOf(ride) {
  const others = ways.filter((w) => w.kind !== "taxi" && w.kind !== "fly" && shortest(w) < ride.minutes * 4 + 45).slice(0, 5);
  if (!others.length) return "";
  return `<h3 class="jn-sub">Instead of a taxi</h3><div class="rides">${others.map((w) => {
    const more = shortest(w) - ride.minutes, price = priceOf(w);
    return `<button type="button" data-way="${esc(w.id)}">${wayIcon(w.kind)}<b>${esc(w.title)}</b>
      <span>${more > 0 ? `${asDuration(more)} longer` : more < 0 ? `${asDuration(-more)} faster` : "Same time"}</span>
      <em>${esc(price || (w.kind === "drive" ? "Your own fuel" : "Price not published"))}</em></button>`;
  }).join("")}</div>`;
}
$("jn-extra").addEventListener("click", (e) => {
  const other = e.target.closest("[data-way]");
  if (other) pick(other.dataset.way);
});

function showExtra(way, j) {
  const links = way.links.map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join("");
  let html = links ? `<div class="jn-links">${links}</div>` : "";
  if (way.kind === "fly") html = `<p>The airports and drives are real, but FlowFind can't see flight timetables. Check that this flight runs on your day.</p>${html}`;
  if (way.kind === "taxi") {
    const { from, to } = stops;
    const uber = new URLSearchParams({ action: "setPickup", "pickup[latitude]": from.lat, "pickup[longitude]": from.lon,
      "dropoff[latitude]": to.lat, "dropoff[longitude]": to.lon, "dropoff[nickname]": to.name });
    html = `<h3 class="jn-sub">See the price now</h3>
      <div class="rides">
        <a href="https://bolt.eu/" target="_blank" rel="noopener" id="open-bolt"><b>Bolt</b><span>In its phone app. Your destination gets copied</span><em>Open</em></a>
        <a href="https://m.uber.com/ul/?${esc(uber.toString())}" target="_blank" rel="noopener"><b>Uber</b><span>Your trip is filled in, sign in to see the fare</span><em>Open</em></a>
      </div>
      <p>Fares change with traffic and demand, and Bolt and Uber show them only in their own apps. You see the exact price there before you order.</p>
      ${insteadOf(j)}`;
  }
  $("jn-extra").innerHTML = html;
  if (way.kind !== "taxi") return;
  $("open-bolt").addEventListener("click", () => {
    const { name, lat, lon } = stops.to;
    navigator.clipboard?.writeText(name === "Pin on the map" ? `${lat.toFixed(5)}, ${lon.toFixed(5)}` : name)
      .then(() => toast("Destination copied. Paste it into Bolt."), () => {});
  });
}

$("jn-departures").addEventListener("click", (e) => {
  const button = e.target.closest("button[data-n]");
  if (button) pick(currentWay().id, +button.dataset.n);
});
$("jn-steps").addEventListener("click", (e) => {
  const leg = pickedJourney()?.legs[e.target.closest("button[data-n]")?.dataset.n];
  if (leg?.points.length) fitOpen([...leg.points, leg.from.point, leg.to.point], { maxZoom: 16, duration: 1200 });
});

function journeyData() {
  const j = mode === "routes" && !byRoad() ? pickedJourney() : null;
  const legs = (j?.legs || []).filter((leg) => leg.points.length > 1);
  const line = (leg) => ({ type: "Feature", properties: { style: leg.kind === "walk" ? "walk" : leg.kind === "fly" ? "fly" : "ride" },
    geometry: { type: "LineString", coordinates: leg.points.map(([lat, lon]) => [lon, lat]) } });
  const dots = legs.filter((leg) => !OWN_WORDS[leg.kind]).flatMap((leg) => [leg.from, leg.to])
    .filter((s) => !["Start", "Destination"].includes(s.name))
    .map((s) => ({ type: "Feature", properties: { name: s.name }, geometry: { type: "Point", coordinates: [s.point[1], s.point[0]] } }));
  return { type: "FeatureCollection", features: [...legs.map(line), ...dots] };
}

function drawJourney() {
  if (!mapReady) return;
  if (map.getSource("journey")) return map.getSource("journey").setData(journeyData());
  map.addSource("journey", { type: "geojson", data: journeyData() });
  const width = (k) => ["interpolate", ["linear"], ["zoom"], 5, 3 * k, 10, 5 * k, 16, 10 * k];
  const style = (name) => ["==", ["get", "style"], name];
  const below = map.getLayer("building-3d") ? "building-3d" : undefined;
  [
    { id: "journey-glow", filter: style("ride"), paint: { "line-color": "#4fe0c8", "line-width": width(2.6), "line-opacity": 0.18, "line-blur": 6 } },
    { id: "journey-casing", filter: style("ride"), paint: { "line-color": "#04161a", "line-width": width(1.5) } },
    { id: "journey-ride", filter: style("ride"), paint: { "line-color": "#4fe0c8", "line-width": width(1) } },
    { id: "journey-fly", filter: style("fly"), paint: { "line-color": "#4fe0c8", "line-width": 3, "line-dasharray": [2, 2] } },
    { id: "journey-walk", filter: style("walk"), paint: { "line-color": "#f5f5f7", "line-width": 4, "line-dasharray": [0, 2] } },
  ].forEach((l) => map.addLayer({ ...l, type: "line", source: "journey", layout: { "line-cap": "round", "line-join": "round" } }, below));
  const isStop = ["==", ["geometry-type"], "Point"];
  map.addLayer({ id: "journey-stop", type: "circle", source: "journey", filter: isStop,
    paint: { "circle-radius": 5, "circle-color": "#0a0d0f", "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
  map.addLayer({ id: "journey-name", type: "symbol", source: "journey", filter: isStop,
    layout: { "text-field": ["get", "name"], "text-font": FONT.regular, "text-size": 13, "text-offset": [0, 1.1], "text-anchor": "top", "text-max-width": 9 },
    paint: { "text-color": "#f5f5f7", "text-halo-color": "#0a0d0f", "text-halo-width": 1.8 } });
}

const fitJourney = () => fitOpen((byRoad() ? routes : pickedJourney().legs).flatMap((leg) => leg.points), { maxZoom: 15.5, duration: 1200 });

const phone = matchMedia("(max-width: 760px)"), details = [...$("journey-panel").children];
function placeJourney() {
  if (phone.matches) $("ways").after(...details); else $("journey-panel").append(...details);
}
phone.addEventListener("change", placeJourney);
placeJourney();
