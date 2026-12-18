const PALETTE = {
  land: "#15181a",
  field: "#1a211b",
  grass: "#1c2c20",
  wood: "#172a1f",
  park: "#1f3b2a",
  wetland: "#173029",
  ice: "#8b959a",
  sand: "#1d1f1f",
  urban: "#1a1d20",
  works: "#202427",
  water: "#0d2c44",
  waterEdge: "#2f7386",
  waterway: "#1c4d68",
  roadMajor: "#7d858b",
  roadMid: "#565e63",
  roadMinor: "#373e42",
  motorway: "#b4bbc0",
  rail: "#3c4246",
  border: "#a9b4b8",
  building: "#1f2427",
  buildingTop: "#4a5459",
  label: "#f1f7fb",
  labelSoft: "#b4bbbf",
  labelFaint: "#8c9599",
  labelWater: "#6cc5d6",
  labelCountry: "#cdd4d6",
  cityDot: "#f1f7fb",
  capitalRing: "#4fe0c8",
  halo: "#0a0c0d",
};

const ELEVATION_RAMP = [
  -8000, "#040918",
  -5000, "#05132a",
  -3000, "#071f3b",
  -1200, "#09304b",
  -200, "#0d495b",
  -20, "#145e68",
  0, "#121719",
  200, "#14191b",
  600, "#171c1e",
  1200, "#1d2224",
  1900, "#282e30",
  2900, "#3a4143",
  4200, "#5f686b",
  5600, "#949da0",
];

const TRAFFIC_RAMP = [0, "#ff4d3d", 0.35, "#ff8a2a", 0.6, "#f0b44a", 0.85, "#5f9db0", 1, "#3f8fa0"];
const SEVERITY_COLOR = { minor: "#f0b44a", moderate: "#ff8a2a", major: "#ff4d3d" };

const FONT = {
  bold: ["Noto Sans Bold"],
  regular: ["Noto Sans Regular"],
  italic: ["Noto Sans Italic"],
};

const NAME = ["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]];
const MAJOR = ["motorway", "trunk", "primary", "secondary", "tertiary"];
const isClass = (list) => ["in", ["get", "class"], ["literal", list]];
const byZoom = (...stops) => ["interpolate", ["linear"], ["zoom"], ...stops];

function road(id, classes, color, minzoom, widths, opacity) {
  return { id, type: "line", source: "osm", "source-layer": "transportation", minzoom,
           filter: ["all", isClass(classes), ["!=", ["get", "brunnel"], "tunnel"]],
           layout: { "line-cap": "round", "line-join": "round" },
           paint: { "line-color": color, "line-width": byZoom(...widths),
                    "line-opacity": byZoom(minzoom, 0, minzoom + 1.5, opacity) } };
}

function flat(id, sourceLayer, classes, color, minzoom, opacity = 1) {
  return { id, type: "fill", source: "osm", "source-layer": sourceLayer, minzoom,
           ...(classes ? { filter: isClass(classes) } : {}),
           paint: { "fill-color": color, "fill-antialias": true,
                    "fill-opacity": minzoom ? byZoom(minzoom, 0, minzoom + 1.5, opacity) : opacity } };
}

function buildMapStyle() {
  return {
    version: 8,
    projection: { type: "globe" },
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sky: {

      "sky-color": "#0a0d0f",
      "horizon-color": "#171c1f",
      "fog-color": "#171c1f",
      "sky-horizon-blend": 0.5,
      "horizon-fog-blend": 0.6,
      "fog-ground-blend": 0.9,
      "atmosphere-blend": byZoom(0, 0.8, 2.5, 0.4, 3.5, 0),
    },
    sources: {

      relief: { type: "raster-dem", encoding: "terrarium", tileSize: 256, maxzoom: 11,
                tiles: [`${location.origin}/tiles/relief/{z}/{x}/{y}.png`],
                attribution: "Elevation Mapzen / AWS" },
      osm: { type: "vector", url: "https://tiles.openfreemap.org/planet",
             attribution: "© OpenStreetMap contributors · OpenFreeMap" },
    },
    layers: [
      { id: "land", type: "background", paint: { "background-color": PALETTE.land } },

      { id: "height", type: "color-relief", source: "relief",
        paint: { "color-relief-color": ["interpolate", ["linear"], ["elevation"], ...ELEVATION_RAMP] } },

      flat("ice", "landcover", ["ice"], PALETTE.ice, 0),
      flat("sand", "landcover", ["sand", "rock"], PALETTE.sand, 4),
      flat("farmland", "landcover", ["farmland"], PALETTE.field, 8, 0.4),
      flat("grass", "landcover", ["grass"], PALETTE.grass, 7, 0.6),
      flat("wood", "landcover", ["wood", "forest"], PALETTE.wood, 7, 0.7),
      flat("wetland", "landcover", ["wetland"], PALETTE.wetland, 6),
      flat("urban", "landuse", ["residential", "commercial", "industrial", "retail"], PALETTE.urban, 9, 0.9),
      flat("works", "landuse", ["commercial", "industrial", "retail"], PALETTE.works, 10, 0.9),
      flat("park", "park", null, PALETTE.park, 9, 0.75),

      { id: "relief", type: "hillshade", source: "relief", minzoom: 3, maxzoom: 15,
        paint: { "hillshade-exaggeration": byZoom(3, 0.6, 9, 0.5, 12, 0.3, 15, 0.15), "hillshade-illumination-direction": 315,
                 "hillshade-shadow-color": "rgba(3, 7, 13, 0.6)",
                 "hillshade-highlight-color": "rgba(225, 235, 238, 0.13)",
                 "hillshade-accent-color": "rgba(0, 0, 0, 0.25)" } },

      { id: "water", type: "fill", source: "osm", "source-layer": "water",
        paint: { "fill-color": PALETTE.water, "fill-opacity": byZoom(3, 0.25, 6, 0.45, 10, 1) } },
      { id: "shore", type: "line", source: "osm", "source-layer": "water", minzoom: 6,
        paint: { "line-color": PALETTE.waterEdge, "line-width": byZoom(4, 0.5, 12, 1, 17, 2),
                 "line-opacity": byZoom(6, 0, 8, 0.6, 13, 0.8) } },
      { id: "waterway", type: "line", source: "osm", "source-layer": "waterway", minzoom: 9,
        paint: { "line-color": PALETTE.waterway, "line-width": byZoom(9, 0.6, 16, 5) } },

      road("road-minor", ["minor", "service"], PALETTE.roadMinor, 11.5, [11.5, 0.4, 13, 0.8, 16, 1.8, 19, 6], 0.9),
      road("road-mid", ["tertiary", "secondary"], PALETTE.roadMid, 9, [9, 0.4, 13, 1, 16, 2.4, 19, 7], 0.65),
      road("road-major", ["primary", "trunk"], PALETTE.roadMajor, 5, [5, 0.4, 10, 1.1, 14, 2, 17, 4, 19, 9], 0.9),
      road("road-motorway", ["motorway"], PALETTE.motorway, 5, [5, 0.5, 10, 1.3, 14, 2.4, 17, 4.5, 19, 10], 0.85),
      { id: "rail", type: "line", source: "osm", "source-layer": "transportation", minzoom: 10, filter: isClass(["rail"]),
        paint: { "line-color": PALETTE.rail, "line-width": 1, "line-opacity": 0.45, "line-dasharray": [3, 3] } },

      { id: "border-casing", type: "line", source: "osm", "source-layer": "boundary",
        filter: ["all", ["==", ["get", "admin_level"], 2], ["!=", ["get", "maritime"], 1]],
        layout: { "line-join": "round" },
        paint: { "line-color": "rgba(0, 0, 0, 0.45)", "line-width": byZoom(1, 2, 6, 3.5, 10, 4),
                 "line-blur": 1, "line-opacity": byZoom(1, 0.8, 9, 0.5, 12, 0.2) } },
      { id: "border", type: "line", source: "osm", "source-layer": "boundary",
        filter: ["all", ["==", ["get", "admin_level"], 2], ["!=", ["get", "maritime"], 1]],
        layout: { "line-join": "round" },
        paint: { "line-color": PALETTE.border, "line-width": byZoom(1, 0.6, 5, 1.1, 8, 1.4),
                 "line-opacity": byZoom(1, 0.6, 7, 0.5, 10, 0.3, 13, 0.15) } },

      { id: "building-3d", type: "fill-extrusion", source: "osm", "source-layer": "building", minzoom: 15,
        paint: {
          "fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["get", "render_height"], 6], 0, PALETTE.building, 40, PALETTE.buildingTop],
          "fill-extrusion-height": byZoom(15, 0, 16.5, ["coalesce", ["get", "render_height"], 6]),
          "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
          "fill-extrusion-opacity": 0.7,
        } },
    ],
  };
}

const CITY_FILTER = ["any",
  ["all", ["==", ["get", "class"], "city"], ["any", [">=", ["zoom"], 5], ["==", ["get", "capital"], 2]]],
  ["all", ["==", ["get", "class"], "town"], [">=", ["zoom"], 8]],
  ["all", ["==", ["get", "class"], "village"], [">=", ["zoom"], 11]]];

const IS_CAPITAL = ["==", ["get", "capital"], 2];

function capitalGlowLayer() {
  return { id: "capital-glow", type: "circle", source: "osm", "source-layer": "place", minzoom: 3, maxzoom: 11.5,
           filter: ["all", CITY_FILTER, IS_CAPITAL],
           paint: { "circle-color": PALETTE.capitalRing, "circle-blur": 0.9,
                    "circle-radius": byZoom(3, 8, 10, 16),
                    "circle-opacity": byZoom(3, 0.35, 10, 0.3, 11.5, 0),
                    "circle-pitch-alignment": "map" } };
}

function cityDotLayer() {
  return { id: "city-dot", type: "circle", source: "osm", "source-layer": "place", minzoom: 3, maxzoom: 11.5,
           filter: CITY_FILTER,
           paint: { "circle-color": PALETTE.cityDot,
                    "circle-radius": byZoom(3, ["case", IS_CAPITAL, 3.2, 2], 10, ["case", IS_CAPITAL, 4.5, ["match", ["get", "class"], "city", 3.5, 3]]),
                    "circle-stroke-color": ["case", IS_CAPITAL, PALETTE.capitalRing, "rgba(0, 0, 0, 0.6)"],
                    "circle-stroke-width": byZoom(3, ["case", IS_CAPITAL, 1.8, 1.2], 10, ["case", IS_CAPITAL, 2.4, 1.2]),
                    "circle-opacity": byZoom(10.5, 1, 11.5, 0), "circle-stroke-opacity": byZoom(10.5, 1, 11.5, 0),
                    "circle-pitch-alignment": "map" } };
}

function labelLayers() {
  const halo = { "text-halo-color": PALETTE.halo, "text-halo-width": 1.2, "text-halo-blur": 1 };
  return [
    capitalGlowLayer(),
    cityDotLayer(),

    { id: "label-country", type: "symbol", source: "osm", "source-layer": "place", maxzoom: 7,

      filter: ["all", ["==", ["get", "class"], "country"],
               ["<=", ["coalesce", ["get", "rank"], 9], ["step", ["zoom"], 2, 3, 4, 4.5, 9]]],
      layout: { "text-field": NAME, "text-font": FONT.regular, "text-letter-spacing": 0.32, "text-transform": "uppercase",
                "text-size": byZoom(2, 10, 5, 14), "text-max-width": 7, "symbol-sort-key": ["coalesce", ["get", "rank"], 9] },
      paint: { "text-color": PALETTE.labelCountry, "text-opacity": byZoom(5.5, 1, 7, 0),
               "text-halo-color": "rgba(0, 0, 0, 0.75)", "text-halo-width": 1.4, "text-halo-blur": 1 } },

    { id: "label-water", type: "symbol", source: "osm", "source-layer": "water_name",
      filter: ["any", ["==", ["get", "class"], "ocean"], [">=", ["zoom"], 5]],
      layout: { "text-field": NAME, "text-font": FONT.italic, "text-size": 12, "text-letter-spacing": 0.1 },
      paint: { "text-color": PALETTE.labelWater, ...halo } },

    { id: "label-street", type: "symbol", source: "osm", "source-layer": "transportation_name", minzoom: 13.5,
      layout: { "symbol-placement": "line", "text-field": NAME, "text-font": FONT.regular, "text-letter-spacing": 0.02,
                "text-size": byZoom(13.5, ["match", ["get", "class"], ["primary", "trunk", "motorway", "secondary"], 11.5, 10.5],
                                    18, ["match", ["get", "class"], ["primary", "trunk", "motorway", "secondary"], 15, 13.5]),
                "symbol-sort-key": ["match", ["get", "class"], ["motorway", "trunk", "primary"], 1, "secondary", 2, 3] },
      paint: { "text-color": "#eef1f3", "text-halo-color": "rgba(6, 8, 10, 0.92)", "text-halo-width": 1.8, "text-halo-blur": 0.5 } },
    { id: "label-poi", type: "symbol", source: "osm", "source-layer": "poi", minzoom: 16,
      filter: ["<=", ["get", "rank"], 15],
      layout: { "text-field": NAME, "text-font": FONT.regular, "text-size": 11, "text-max-width": 8 },
      paint: { "text-color": PALETTE.labelFaint, ...halo } },
    { id: "label-district", type: "symbol", source: "osm", "source-layer": "place", minzoom: 11,
      filter: isClass(["suburb", "quarter", "neighbourhood"]),
      layout: { "text-field": NAME, "text-font": FONT.regular, "text-size": byZoom(11, 11.5, 15, 13.5), "text-letter-spacing": 0.15,
                "text-max-width": 8 },
      paint: { "text-color": "#b9c1c5", "text-halo-color": "rgba(6, 8, 10, 0.85)", "text-halo-width": 1.5 } },

    { id: "label-town", type: "symbol", source: "osm", "source-layer": "place", minzoom: 3,
      filter: CITY_FILTER,
      layout: { "text-field": NAME, "text-font": FONT.bold, "text-letter-spacing": 0.01,
                "text-variable-anchor": ["left", "right", "top", "bottom"], "text-radial-offset": byZoom(3, 0.55, 10, 0.7, 11, 0),
                "text-justify": "auto", "symbol-sort-key": ["coalesce", ["get", "rank"], 20],
                "text-size": byZoom(3, ["case", IS_CAPITAL, 13, ["match", ["get", "class"], "city", 11, 10]],
                                    10, ["case", IS_CAPITAL, 18, ["match", ["get", "class"], "city", 16, "town", 13, 11]],
                                    14, ["case", IS_CAPITAL, 22, ["match", ["get", "class"], "city", 20, "town", 16, 13]]) },

      paint: { "text-color": ["case", IS_CAPITAL, "#ffffff", "#e6e9ec"],
               "text-halo-color": "rgba(4, 6, 8, 0.9)", "text-halo-blur": 0.6,
               "text-halo-width": ["case", IS_CAPITAL, 2, 1.6] } },
  ];
}

function trafficLayer(source, sourceLayer, level, isClosed, filter) {
  const byLevel = (slow, free) => ["interpolate", ["linear"], level, 0, slow, 1, free];
  const color = ["case", isClosed, "#ff2d3d", ["interpolate", ["linear"], level, ...TRAFFIC_RAMP]];
  const width = (k) => ["interpolate", ["exponential", 1.4], ["zoom"],
    9, byLevel(1 * k, 0.8 * k), 14, byLevel(2.4 * k, 2 * k), 17, byLevel(4.5 * k, 3.8 * k), 19, byLevel(8 * k, 6.8 * k)];
  const base = { type: "line", source, "source-layer": sourceLayer, ...(filter ? { filter } : {}),
                 layout: { "line-cap": "round", "line-join": "round" } };
  return [
    { ...base, id: "traffic-casing", paint: { "line-color": "#0e1113", "line-width": width(1.9),
      "line-opacity": byZoom(11, 0, 12.5, byLevel(0.85, 0.45)) } },
    { ...base, id: "traffic-glow", paint: { "line-color": color, "line-width": width(4), "line-blur": width(3),
      "line-opacity": byZoom(9, 0, 11, byLevel(0.22, 0)) } },
    { ...base, id: "traffic", paint: { "line-color": color, "line-width": width(1), "line-blur": 0.4,
      "line-opacity": byZoom(8.5, 0, 10, byLevel(0.95, 0.4)) } },
  ];
}

function liveTrafficLayers() {
  const layers = trafficLayer("traffic", "Traffic flow", ["get", "traffic_level"], ["has", "road_closure"]);

  const side = ["case",
    ["!=", ["get", "traffic_road_coverage"], "one_side"], 0,
    ["has", "left_hand_traffic"], -1,
    1];
  layers.forEach((l) => (l.paint["line-offset"] = byZoom(12, ["*", 1, side], 16, ["*", 2.5, side], 19, ["*", 6, side])));
  return layers;
}

function demoTrafficLayers(seed) {
  const level = ["/", ["%", ["+", ["*", ["length", ["to-string", NAME]], 7], seed], 10], 9];
  return trafficLayer("osm", "transportation_name", level, false, isClass(MAJOR));
}

function incidentLineLayers() {
  const groups = { minor: ["minor"], moderate: ["moderate"], major: ["major", "closure", "unknown"] };
  return Object.entries(groups).map(([name, severities]) => ({
    id: `incident-line-${name}`, type: "line", source: "incident-lines", minzoom: 10,
    filter: ["in", ["get", "severity"], ["literal", severities]],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-gradient": ["interpolate", ["linear"], ["line-progress"],
        0, "rgba(0,0,0,0)", 0.06, SEVERITY_COLOR[name], 0.94, SEVERITY_COLOR[name], 1, "rgba(0,0,0,0)"],

      "line-width": ["interpolate", ["exponential", 1.4], ["zoom"], 9, 1, 14, 2.4, 17, 4.5, 19, 8],
    },
  }));
}

const SINGLE = ["!", ["has", "point_count"]];
const BIG = ["==", ["get", "big"], true];
const JAM = ["==", ["get", "kind"], "jam"];
const PIN_ZOOM = 14.5;

function incidentPinLayers() {
  const sev = ["match", ["get", "severity"], "minor", SEVERITY_COLOR.minor, "moderate", SEVERITY_COLOR.moderate, SEVERITY_COLOR.major];
  const show = (value) => byZoom(9.5, 0, 10.5, value);

  const worst = ["step", ["get", "worst"], SEVERITY_COLOR.minor, 2, SEVERITY_COLOR.moderate, 3, SEVERITY_COLOR.major];
  return [
    { id: "incident-cluster-glow", type: "circle", source: "incident-points", minzoom: 9.5, filter: ["has", "point_count"],
      paint: { "circle-color": worst, "circle-blur": 0.9, "circle-opacity": show(0.3),
               "circle-radius": ["interpolate", ["linear"], ["get", "point_count"], 2, 20, 20, 30, 80, 40] } },
    { id: "incident-cluster", type: "circle", source: "incident-points", minzoom: 9.5, filter: ["has", "point_count"],
      paint: { "circle-color": "rgba(20, 23, 25, 0.92)", "circle-stroke-color": worst, "circle-stroke-width": 2,
               "circle-radius": ["interpolate", ["linear"], ["get", "point_count"], 2, 12, 20, 17, 80, 23],
               "circle-opacity": show(1), "circle-stroke-opacity": show(1) } },
    { id: "incident-cluster-count", type: "symbol", source: "incident-points", minzoom: 9.5, filter: ["has", "point_count"],
      layout: { "text-field": ["get", "point_count_abbreviated"], "text-font": FONT.bold, "text-size": 12.5,
                "text-allow-overlap": true, "text-ignore-placement": true },
      paint: { "text-color": "#f4f5f6", "text-opacity": show(1) } },

    { id: "incident-pulse", type: "circle", source: "incident-points", minzoom: 9.5, filter: ["all", SINGLE, BIG],
      paint: { "circle-color": "rgba(0,0,0,0)", "circle-stroke-color": "#ff3b30", "circle-stroke-width": 2,
               "circle-radius": byZoom(10, 17, 16, 27), "circle-stroke-opacity": show(0.45) } },
    { id: "incident-halo", type: "circle", source: "incident-points", minzoom: 9.5, filter: ["all", SINGLE, BIG],
      paint: { "circle-color": "#ff3b30", "circle-radius": byZoom(10, 18, 16, 30), "circle-blur": 0.9, "circle-opacity": show(0.45) } },

    { id: "incident-pin", type: "circle", source: "incident-points", minzoom: 9.5, filter: SINGLE,
      layout: { "circle-sort-key": ["case", BIG, 10, JAM, 0, ["get", "rank"]] },
      paint: { "circle-color": ["step", ["zoom"], ["case", BIG, "#ff3b30", JAM, sev, "#f4f5f6"],
                                PIN_ZOOM, ["case", BIG, "#ff3b30", "#f4f5f6"]],
               "circle-radius": ["interpolate", ["exponential", 1.3], ["zoom"],
                 10, ["case", BIG, 12, JAM, 3.5, 6],
                 14, ["case", BIG, 16, JAM, 5.5, 8.5],
                 PIN_ZOOM, ["case", BIG, 17, JAM, 9.5, 9],
                 17, ["case", BIG, 21, JAM, 13, 11.5]],
               "circle-stroke-color": ["step", ["zoom"], ["case", BIG, "#ffffff", JAM, "#0a0d0f", sev],
                                       PIN_ZOOM, ["case", BIG, "#ffffff", sev]],
               "circle-stroke-width": ["step", ["zoom"], ["case", BIG, 3, 1.5], PIN_ZOOM, ["case", BIG, 3, JAM, 2.5, 1.5]],
               "circle-opacity": show(1), "circle-stroke-opacity": show(1) } },
    { id: "incident-icon", type: "symbol", source: "incident-points", minzoom: 9.5, filter: SINGLE,
      layout: { "icon-image": ["concat", "inc-", ["get", "kind"], ["case", BIG, "-big", ""]],
                "icon-size": ["interpolate", ["exponential", 1.3], ["zoom"],
                  10, ["case", BIG, 0.8, 0.42], PIN_ZOOM, ["case", BIG, 1.1, 0.6], 17, ["case", BIG, 1.35, JAM, 0.85, 0.72]],
                "symbol-sort-key": ["case", BIG, 10, ["get", "rank"]],
                "icon-allow-overlap": true, "icon-ignore-placement": true },

      paint: { "icon-opacity": ["step", ["zoom"], 0, 10.5, ["case", JAM, 0, 1], PIN_ZOOM, 1] } },
  ];
}
