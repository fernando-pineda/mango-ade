import type { ExpressionSpecification, StyleSpecification } from "maplibre-gl";

/**
 * The places widgets' map: MapLibre GL drawing OpenFreeMap's free
 * OpenStreetMap vector tiles (no account, key or billing). Colours are
 * sampled from the Figma reference: warm grey land, peach commercial blocks,
 * lavender streets, mint parks, sky water and spaced uppercase districts.
 *
 * To serve Mapbox or MapTiler tiles instead, point `sources.openmaptiles.url`
 * and `glyphs` at that provider (with its token); the layers use the
 * OpenMapTiles schema both of them speak.
 *
 * Raw map colours, no tokens: the map draws them on a WebGL canvas, outside
 * the CSS cascade, so each theme gets its own palette here.
 */

export const PLACES_MAP_TILES = "https://tiles.openfreemap.org/planet";
export const PLACES_MAP_GLYPHS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";
export const PLACES_MAP_ATTRIBUTION = "© OpenStreetMap contributors, OpenMapTiles, OpenFreeMap";

interface MapPalette {
  land: string;
  commercial: string;
  campus: string;
  hospital: string;
  park: string;
  parkEdge: string;
  pitch: string;
  water: string;
  building: string;
  minor: string;
  street: string;
  major: string;
  rail: string;
  district: string;
  city: string;
  halo: string;
  /** The itinerary line between stops. */
  route: string;
}

const LIGHT: MapPalette = {
  land: "#f4f0ef",
  commercial: "#feecdf",
  campus: "#efe5d0",
  hospital: "#f3dfdf",
  park: "#b3eaad",
  parkEdge: "#ffffff",
  pitch: "#9fe599",
  water: "#98dcfe",
  building: "#efe9e8",
  minor: "#dadce6",
  street: "#d2d6e3",
  major: "#a4a6c2",
  rail: "#d8dae5",
  district: "#666666",
  city: "#111111",
  halo: "#ffffff",
  route: "#1f7aff",
};

const DARK: MapPalette = {
  land: "#1c1c1f",
  commercial: "#262220",
  campus: "#24231d",
  hospital: "#2a2023",
  park: "#1d3322",
  parkEdge: "#1c1c1f",
  pitch: "#21402a",
  water: "#173246",
  building: "#232326",
  minor: "#2b2c33",
  street: "#33343d",
  major: "#4a4c62",
  rail: "#2b2c33",
  district: "#a3a3ab",
  city: "#f5f5f5",
  halo: "#1c1c1f",
  route: "#3392ff",
};

/** Road width in px by zoom: thin at the city view, wide when zoomed in. */
function width(base: number, max: number): ExpressionSpecification {
  return ["interpolate", ["exponential", 1.6], ["zoom"], 11, base, 18, max];
}

/** The itinerary line: straight legs through the stops, in order. */
export function placesRouteData(route: [number, number][]): {
  type: "Feature";
  properties: Record<string, never>;
  geometry: { type: "LineString"; coordinates: [number, number][] };
} {
  return { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: route } };
}

/**
 * The map's style. With a `route` (two or more [lng, lat] stops) a dashed
 * line joins them under the labels; update it later through the
 * `places-route` source's setData.
 */
export function placesMapStyle(theme: "light" | "dark" = "light", route?: [number, number][]): StyleSpecification {
  const c = theme === "dark" ? DARK : LIGHT;
  const style = buildStyle(theme, c);
  if (!route || route.length < 2) return style;
  const labels = style.layers.findIndex((l) => l.id === "place-district");
  style.sources["places-route"] = { type: "geojson", data: placesRouteData(route) };
  style.layers.splice(
    labels,
    0,
    {
      id: "places-route-casing",
      type: "line",
      source: "places-route",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": c.halo, "line-width": width(5, 9), "line-opacity": 0.9 },
    },
    {
      id: "places-route",
      type: "line",
      source: "places-route",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": c.route, "line-width": width(2.5, 4.5), "line-dasharray": [1.4, 1.6] },
    },
  );
  return style;
}

function buildStyle(theme: "light" | "dark", c: MapPalette): StyleSpecification {
  return {
    version: 8,
    name: `boardui-restaurants-${theme}`,
    glyphs: PLACES_MAP_GLYPHS,
    sources: {
      openmaptiles: { type: "vector", url: PLACES_MAP_TILES, attribution: PLACES_MAP_ATTRIBUTION },
    },
    layers: [
      { id: "land", type: "background", paint: { "background-color": c.land } },
      {
        id: "landuse-commercial",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landuse",
        filter: ["in", ["get", "class"], ["literal", ["commercial", "retail"]]],
        paint: { "fill-color": c.commercial },
      },
      {
        id: "landuse-campus",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landuse",
        filter: ["in", ["get", "class"], ["literal", ["university", "college", "school", "kindergarten"]]],
        paint: { "fill-color": c.campus },
      },
      {
        id: "landuse-hospital",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landuse",
        filter: ["==", ["get", "class"], "hospital"],
        paint: { "fill-color": c.hospital },
      },
      {
        id: "landcover-green",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landcover",
        filter: ["in", ["get", "class"], ["literal", ["grass", "wood", "farmland"]]],
        paint: { "fill-color": c.park },
      },
      {
        id: "park",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "park",
        paint: { "fill-color": c.park, "fill-outline-color": c.parkEdge },
      },
      {
        id: "landuse-green",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landuse",
        filter: ["in", ["get", "class"], ["literal", ["cemetery", "playground", "garden"]]],
        paint: { "fill-color": c.park },
      },
      {
        id: "landuse-pitch",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landuse",
        filter: ["in", ["get", "class"], ["literal", ["pitch", "stadium"]]],
        paint: { "fill-color": c.pitch },
      },
      {
        id: "water",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "water",
        paint: { "fill-color": c.water },
      },
      {
        id: "waterway",
        type: "line",
        source: "openmaptiles",
        "source-layer": "waterway",
        paint: { "line-color": c.water, "line-width": width(1, 4) },
      },
      {
        id: "building",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "building",
        minzoom: 16,
        paint: { "fill-color": c.building, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 16, 0, 17, 1] },
      },
      {
        id: "road-minor",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        filter: ["in", ["get", "class"], ["literal", ["minor", "service", "track"]]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": c.minor, "line-width": width(0.6, 9) },
      },
      {
        id: "road-street",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        filter: ["in", ["get", "class"], ["literal", ["secondary", "tertiary"]]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": c.street, "line-width": width(1, 13) },
      },
      {
        id: "road-major",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        filter: ["in", ["get", "class"], ["literal", ["primary", "trunk", "motorway"]]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": c.major, "line-width": width(1.6, 16) },
      },
      {
        id: "rail",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        filter: ["all", ["==", ["get", "class"], "rail"], ["!=", ["get", "brunnel"], "tunnel"]],
        paint: { "line-color": c.rail, "line-width": width(0.6, 2.5) },
      },
      {
        id: "place-district",
        type: "symbol",
        source: "openmaptiles",
        "source-layer": "place",
        filter: ["in", ["get", "class"], ["literal", ["suburb", "quarter", "neighbourhood"]]],
        layout: {
          "text-field": ["upcase", ["coalesce", ["get", "name:en"], ["get", "name"]]],
          "text-font": ["Noto Sans Bold"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 12, 11, 16, 15],
          "text-letter-spacing": 0.18,
          "text-max-width": 8,
          "text-padding": 24,
        },
        paint: { "text-color": c.district, "text-halo-color": c.halo, "text-halo-width": 1.5 },
      },
      {
        id: "place-city",
        type: "symbol",
        source: "openmaptiles",
        "source-layer": "place",
        filter: ["==", ["get", "class"], "city"],
        layout: {
          "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
          "text-font": ["Noto Sans Bold"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 10, 18, 15, 26],
        },
        paint: { "text-color": c.city, "text-halo-color": c.halo, "text-halo-width": 2 },
      },
    ],
  };
}
