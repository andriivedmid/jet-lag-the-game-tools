import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminArea, Bounds, LatLng, PendingQuestion, TransitStation, WeatherTable } from "../types";
import { boundsFor, cellIndexAt, haversineMeters, makeCellCenters } from "./geo";
import {
  adminDivisionFor,
  clearAdminCaches,
  clearPoiCache,
  clearStationCache,
  clearWeatherCache,
  nearestAmong,
  nearestPoiToPoint,
  parseAdminString,
  sampleWeather,
  sortAdminHierarchy,
  weatherValueLabel,
} from "./external";
import { computeAnswer, rewardFor, type SolverContext } from "./solver";
import { clearGeoFeatureCaches } from "./geoFeatures";

const center: LatLng = { lat: 37.7749, lng: -122.4194 };
const bounds: Bounds = boundsFor(center, 2.5);
const { lats, lngs } = makeCellCenters(bounds, 84);

function ctx(hider: LatLng, units: "imperial" | "metric" = "imperial", stations: TransitStation[] = []): SolverContext {
  return { bounds, hider, units, mode: "standard", size: "small", stations };
}

function pending(overrides: Partial<PendingQuestion>): PendingQuestion {
  return {
    id: "q1",
    defId: "test",
    mode: "standard",
    category: "radar",
    kind: "radar",
    group: "test",
    label: "test",
    icon: "📡",
    prompt: "test",
    at: center,
    askedAtSec: 0,
    repeatCount: 0,
    askKey: "test",
    params: {},
    ...overrides,
  };
}

function countKept(filter: (lat: number, lng: number, i: number) => boolean): number {
  let kept = 0;
  for (let i = 0; i < lats.length; i++) if (filter(lats[i], lngs[i], i)) kept++;
  return kept;
}

/** Evaluate a keep predicate at the grid cell closest to a lat/lng. */
function keptAt(
  res: { keep: (lat: number, lng: number, i: number) => boolean },
  lat: number,
  lng: number,
  b: Bounds = bounds,
  la: Float64Array = lats,
  ln: Float64Array = lngs,
): boolean {
  const i = cellIndexAt(b, 84, { lat, lng });
  return res.keep(la[i], ln[i], i);
}

beforeEach(() => {
  clearAdminCaches();
  clearPoiCache();
  clearStationCache();
  clearGeoFeatureCaches();
  clearWeatherCache();
});
afterEach(() => {
  vi.restoreAllMocks();
  clearAdminCaches();
  clearPoiCache();
  clearGeoFeatureCaches();
  clearWeatherCache();
});

describe("radar", () => {
  it("answers yes inside the radius, keeps the disc and removes the outside", async () => {
    const hider = { lat: center.lat + 0.004, lng: center.lng + 0.003 };
    const p = pending({ params: { radiusM: 1609.344, radiusLabel: "1 mi" } });
    const res = await computeAnswer(p, ctx(hider));
    expect(res.answer).toBe("yes");
    expect(res.label).toBe("Yes");
    expect(res.negative).toBe(false);
    const kept = countKept(res.keep);
    expect(kept).toBeGreaterThan(7056 * 0.28);
    expect(kept).toBeLessThan(7056 * 0.36);
    expect(res.keep(hider.lat, hider.lng, 0)).toBe(true);
  });

  it("answers no outside the radius, keeps the outside ring and removes the disc", async () => {
    const hider = { lat: center.lat + 0.03, lng: center.lng + 0.01 };
    const p = pending({ params: { radiusM: 1609.344, radiusLabel: "1 mi" } });
    const res = await computeAnswer(p, ctx(hider));
    expect(res.answer).toBe("no");
    expect(res.negative).toBe(true);
    expect(res.keep(hider.lat, hider.lng, 0)).toBe(true);
    expect(res.keep(center.lat, center.lng, 0)).toBe(false);
    const inside = countKept((lat, lng) => haversineMeters({ lat, lng }, center) <= 1609.344 + 0.01);
    expect(countKept(res.keep)).toBeCloseTo(7056 - inside, -2);
  });

  it("expert mode reward doubles on a No and stays normal on a Yes", () => {
    const rNo = rewardFor(pending({ mode: "expert", category: "radar" }), "expert", {
      answer: "no",
      label: "No",
      detail: "",
      negative: true,
      keep: () => true,
    });
    expect(rNo).toEqual({ draw: 4, keep: 2 });
    const rYes = rewardFor(pending({ mode: "expert", category: "radar" }), "expert", {
      answer: "yes",
      label: "Yes",
      detail: "",
      negative: false,
      keep: () => true,
    });
    expect(rYes).toEqual({ draw: 2, keep: 1 });
  });
});

describe("thermometer", () => {
  it("compares the hider's distance before and after the seekers move", async () => {
    const from = { lat: center.lat, lng: center.lng };
    const at = { lat: center.lat + 0.02, lng: center.lng };
    const hider = { lat: center.lat + 0.03, lng: center.lng };
    const p = pending({ category: "thermometer", kind: "thermometer", at, from, params: { distanceM: 1600, distanceLabel: "1 mi" } });
    const res = await computeAnswer(p, ctx(hider));
    expect(res.answer).toBe("hotter");
    expect(res.negative).toBe(false);
    expect(keptAt(res, hider.lat, hider.lng)).toBe(true);
    expect(keptAt(res, center.lat - 0.01, center.lng)).toBe(false);
  });

  it("answers colder and doubles the expert reward", async () => {
    const from = { lat: center.lat, lng: center.lng };
    const at = { lat: center.lat + 0.02, lng: center.lng };
    const hider = { lat: center.lat - 0.03, lng: center.lng };
    const p = pending({ mode: "expert", category: "thermometer", kind: "thermometer", at, from, params: { distanceM: 1600, distanceLabel: "1 mi" } });
    const res = await computeAnswer(p, ctx(hider));
    expect(res.answer).toBe("colder");
    expect(res.negative).toBe(true);
    expect(rewardFor(p, "expert", res)).toEqual({ draw: 4, keep: 2 });
  });
});

describe("coordinate matching", () => {
  it("chops to the hider's latitude degree band when the seekers are in a different band", async () => {
    const b: Bounds = boundsFor({ lat: 37.999, lng: -122.4194 }, 2.5);
    const c = makeCellCenters(b, 84);
    const c2: SolverContext = { bounds: b, hider: { lat: 38.02, lng: b.west + 0.01 }, units: "imperial", mode: "standard", size: "small", stations: [] };
    const seeker = { lat: 37.98, lng: (b.east + b.west) / 2 };
    const p = pending({ category: "matching", kind: "coord-match", at: seeker, params: { axis: "lat" } });
    const res = await computeAnswer(p, c2);
    expect(res.answer).toBe("no");
    expect(res.negative).toBe(true);
    expect(keptAt(res, 38.01, seeker.lng, b, c.lats, c.lngs)).toBe(true);
    expect(keptAt(res, 37.97, seeker.lng, b, c.lats, c.lngs)).toBe(false);
    let kept = 0;
    let band38 = 0;
    for (let i = 0; i < c.lats.length; i++) {
      if (res.keep(c.lats[i], c.lngs[i], i)) kept++;
      if (Math.floor(c.lats[i]) === 38) band38++;
    }
    expect(kept).toBe(band38);
    expect(band38).toBeGreaterThan(0);
    expect(band38).toBeLessThan(7056);
  });

  it("answers yes when both are in the same degree band and keeps that band only", async () => {
    const b: Bounds = boundsFor({ lat: 37.999, lng: -122.4194 }, 2.5);
    const c = makeCellCenters(b, 84);
    const c2: SolverContext = { bounds: b, hider: { lat: 37.99, lng: b.west + 0.01 }, units: "imperial", mode: "standard", size: "small", stations: [] };
    const seeker = { lat: 37.98, lng: (b.east + b.west) / 2 };
    const p = pending({ category: "matching", kind: "coord-match", at: seeker, params: { axis: "lat" } });
    const res = await computeAnswer(p, c2);
    expect(res.answer).toBe("yes");
    expect(keptAt(res, 37.97, seeker.lng, b, c.lats, c.lngs)).toBe(true);
    expect(keptAt(res, 38.01, seeker.lng, b, c.lats, c.lngs)).toBe(false);
  });
});

describe("administrative divisions & country", () => {
  const COUNTRY: AdminArea = { level: 2, id: "3600000002", name: "Countryland" };
  const NEIGHBOR: AdminArea = { level: 2, id: "3600000099", name: "Neighborland" };
  const NORTH: AdminArea = { level: 4, id: "3600000004", name: "North State" };
  const SOUTH: AdminArea = { level: 4, id: "3600000005", name: "South State" };
  const ALPHA_COUNTY: AdminArea = { level: 6, id: "3600000006", name: "Alpha County" };
  const ALPHA_CITY: AdminArea = { level: 6, id: "3600000007", name: "Alpha City" };
  const BETA_COUNTY: AdminArea = { level: 6, id: "3600000008", name: "Beta County" };
  const BETA_CITY: AdminArea = { level: 8, id: "3600000009", name: "Beta City" };
  const GAMMA_COUNTY: AdminArea = { level: 6, id: "3600000010", name: "Gamma County" };
  const GAMMA_CITY: AdminArea = { level: 8, id: "3600000011", name: "Gamma City" };

  const STATIONS: TransitStation[] = [
    { id: "node/101", name: "Alpha", lat: 37.78, lng: -122.42, kind: "subway" },
    { id: "node/102", name: "Beta", lat: 37.76, lng: -122.43, kind: "rail" },
    { id: "node/103", name: "Gamma", lat: 37.79, lng: -122.41, kind: "tram" },
    { id: "node/104", name: "Delta", lat: 37.77, lng: -122.44, kind: "ferry" },
  ];

  function boxRing(south: number, west: number, north: number, east: number) {
    return [
      { lat: south, lon: west },
      { lat: south, lon: east },
      { lat: north, lon: east },
      { lat: north, lon: west },
      { lat: south, lon: west },
    ];
  }

  function adminRelation(area: AdminArea, ring: Array<{ lat: number; lon: number }>) {
    return {
      type: "relation",
      id: Number(area.id) - 3_600_000_000,
      tags: { boundary: "administrative", admin_level: String(area.level), name: area.name },
      members: [{ type: "way", role: "outer", geometry: ring }],
    };
  }

  // Polygons matching the intended memberships: Alpha (37.78,-122.42), Beta (37.76,-122.43),
  // Gamma (37.79,-122.41); Delta (37.77,-122.44) intentionally lies outside every area.
  const adminRelations = [
    adminRelation(COUNTRY, boxRing(37.755, -122.436, 37.786, -122.409)),
    adminRelation(NORTH, boxRing(37.754, -122.437, 37.786, -122.409)),
    adminRelation(NEIGHBOR, boxRing(37.786, -122.416, 37.796, -122.405)),
    adminRelation(SOUTH, boxRing(37.785, -122.417, 37.797, -122.404)),
    adminRelation(ALPHA_COUNTY, boxRing(37.777, -122.423, 37.783, -122.417)),
    adminRelation(ALPHA_CITY, boxRing(37.777, -122.423, 37.783, -122.417)),
    adminRelation(BETA_COUNTY, boxRing(37.758, -122.433, 37.762, -122.427)),
    adminRelation(BETA_CITY, boxRing(37.758, -122.433, 37.762, -122.427)),
    adminRelation(GAMMA_COUNTY, boxRing(37.788, -122.413, 37.792, -122.408)),
    adminRelation(GAMMA_CITY, boxRing(37.788, -122.413, 37.792, -122.408)),
  ];

  function mockAdminFetch(seekerAreas: AdminArea[]) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: { body?: string }) => {
        const body = decodeURIComponent(String(init?.body ?? ""));
        const elements = body.includes("is_in(")
          ? seekerAreas.map((a) => ({ type: "area", id: Number(a.id), tags: { admin_level: String(a.level), name: a.name } }))
          : adminRelations;
        return new Response(JSON.stringify({ elements }), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
  }

  const seekerAreas = [NEIGHBOR, NORTH, ALPHA_COUNTY, ALPHA_CITY];

  function adminPending(rank: number, mode: "standard" | "expert" = "standard"): PendingQuestion {
    return pending({
      mode,
      category: "matching",
      kind: "admin-match",
      at: center,
      params: { adminRank: rank },
    });
  }

  it("parses admin strings and orders divisions by admin level (county before city on ties)", () => {
    const parsed = parseAdminString("{2:Countryland|3600000002};{4:North State|3600000004};{6:Alpha County|3600000006};{6:Alpha City|3600000007};");
    expect(parsed).toHaveLength(4);
    expect(parsed[0]).toEqual(COUNTRY);
    const sorted = sortAdminHierarchy([COUNTRY, NORTH, ALPHA_CITY, ALPHA_COUNTY]);
    expect(sorted.map((a) => a.name)).toEqual(["Countryland", "North State", "Alpha County", "Alpha City"]);
    // Ranks use one division per distinct admin level: country, state, (state+county+city→) county/city, none.
    // Alpha has both "Alpha County" and "Alpha City" at level 6; the shorter canonical name wins.
    expect(adminDivisionFor(sorted, 0)?.name).toBe("Countryland");
    expect(adminDivisionFor(sorted, 1)?.name).toBe("North State");
    expect(adminDivisionFor(sorted, 2)?.name).toBe("Alpha City");
    expect(adminDivisionFor(sorted, 3)).toBeNull();
    expect(adminDivisionFor(sorted, 4)).toBeNull();
    expect(adminDivisionFor(parsed, 2)?.name).toBe("Alpha City");
    // A point with a level-8 city has that city as its 3rd division.
    expect(adminDivisionFor([COUNTRY, NORTH, BETA_COUNTY, BETA_CITY], 2)?.name).toBe("Beta County");
    expect(adminDivisionFor([COUNTRY, NORTH, BETA_COUNTY, BETA_CITY], 3)?.name).toBe("Beta City");
  });

  it("1st admin division: Yes keeps stations in the same state, eliminates others, and leaves unknown stations", async () => {
    mockAdminFetch(seekerAreas);
    // Hider at Alpha (North State); seeker also in North State.
    const res = await computeAnswer(adminPending(1), ctx(STATIONS[0], "imperial", STATIONS));
    expect(res.answer).toBe("yes");
    expect(res.negative).toBe(false);
    expect(res.detail).toContain("North State");
    expect(res.keep(STATIONS[0].lat, STATIONS[0].lng, 0)).toBe(true); // Alpha: North State
    expect(res.keep(STATIONS[1].lat, STATIONS[1].lng, 1)).toBe(true); // Beta: North State
    expect(res.keep(STATIONS[2].lat, STATIONS[2].lng, 2)).toBe(false); // Gamma: South State
    expect(res.keep(STATIONS[3].lat, STATIONS[3].lng, 3)).toBe(true); // Delta: unknown → kept
    // The impossible area uses the exact division polygon, not a raster grid.
    expect(res.areaOps).toHaveLength(1);
    expect(res.areaOps![0].kind).toBe("polygons");
    if (res.areaOps![0].kind === "polygons") {
      expect(res.areaOps![0].keepInside).toBe(true);
      expect(res.areaOps![0].polygons.length).toBeGreaterThan(0);
    }
  });

  it("2nd admin division: Yes keeps only stations in the same county/city division", async () => {
    mockAdminFetch(seekerAreas); // seeker 2nd division = Alpha City (canonical level 6)
    const res = await computeAnswer(adminPending(2), ctx(STATIONS[0], "imperial", STATIONS));
    expect(res.answer).toBe("yes");
    expect(res.detail).toContain("Alpha City");
    expect(res.keep(STATIONS[0].lat, STATIONS[0].lng, 0)).toBe(true); // Alpha City
    expect(res.keep(STATIONS[1].lat, STATIONS[1].lng, 1)).toBe(false); // Beta County
    expect(res.keep(STATIONS[2].lat, STATIONS[2].lng, 2)).toBe(false); // Gamma County
    expect(res.keep(STATIONS[3].lat, STATIONS[3].lng, 3)).toBe(true); // unknown
  });

  it("3rd admin division: Yes keeps stations with no 3rd division while eliminating stations that have one", async () => {
    mockAdminFetch(seekerAreas); // seeker has no level-8+ area → 3rd division = none
    const res = await computeAnswer(adminPending(3), ctx(STATIONS[0], "imperial", STATIONS));
    expect(res.answer).toBe("yes");
    expect(res.detail).toContain("none mapped");
    expect(res.keep(STATIONS[0].lat, STATIONS[0].lng, 0)).toBe(true); // Alpha: none (matches seekers)
    expect(res.keep(STATIONS[1].lat, STATIONS[1].lng, 1)).toBe(false); // Beta: Beta City
    expect(res.keep(STATIONS[2].lat, STATIONS[2].lng, 2)).toBe(false); // Gamma: Gamma City
    expect(res.keep(STATIONS[3].lat, STATIONS[3].lng, 3)).toBe(true); // unknown
  });

  it("2nd admin division: No from a different county eliminates the seeker's division and doubles Expert reward", async () => {
    mockAdminFetch(seekerAreas);
    const res = await computeAnswer(adminPending(2, "expert"), ctx(STATIONS[1], "imperial", STATIONS));
    expect(res.answer).toBe("no");
    expect(res.negative).toBe(true);
    expect(res.detail).toContain("Beta County");
    expect(res.detail).toContain("Alpha City");
    expect(res.keep(STATIONS[0].lat, STATIONS[0].lng, 0)).toBe(false); // Alpha City == seeker → ruled out
    expect(res.keep(STATIONS[1].lat, STATIONS[1].lng, 1)).toBe(true); // Beta County
    expect(res.keep(STATIONS[2].lat, STATIONS[2].lng, 2)).toBe(true); // Gamma County
    expect(res.keep(STATIONS[3].lat, STATIONS[3].lng, 3)).toBe(true); // unknown
    expect(rewardFor(adminPending(2, "expert"), "expert", res)).toEqual({ draw: 4, keep: 2 });
    expect(res.areaOps?.[0]).toMatchObject({ kind: "polygons", keepInside: false });
  });

  it("country matching compares admin_level 2 and eliminates stations in the seekers' country on No", async () => {
    mockAdminFetch(seekerAreas); // seekers in Neighborland (Gamma's country)
    const res = await computeAnswer(adminPending(0), ctx(STATIONS[0], "imperial", STATIONS));
    expect(res.answer).toBe("no");
    expect(res.detail).toContain("Countryland");
    expect(res.detail).toContain("Neighborland");
    expect(res.keep(STATIONS[0].lat, STATIONS[0].lng, 0)).toBe(true); // Countryland
    expect(res.keep(STATIONS[1].lat, STATIONS[1].lng, 1)).toBe(true); // Countryland
    expect(res.keep(STATIONS[2].lat, STATIONS[2].lng, 2)).toBe(false); // Neighborland == seeker
    expect(res.keep(STATIONS[3].lat, STATIONS[3].lng, 3)).toBe(true); // unknown
  });

  it("4th admin division: when neither side has a 4th division mapped, both are 'none mapped'", async () => {
    mockAdminFetch(seekerAreas);
    const res = await computeAnswer(adminPending(4), ctx(STATIONS[0], "imperial", STATIONS));
    expect(res.answer).toBe("yes");
    expect(res.detail).toContain("none mapped");
    for (let i = 0; i < STATIONS.length; i++) expect(res.keep(STATIONS[i].lat, STATIONS[i].lng, i)).toBe(true);
  });
});

describe("matching & measuring with OpenStreetMap POIs", () => {
  const museums = [
    { type: "node", id: 1, lat: 37.78, lon: -122.42, tags: { name: "North Museum" } },
    { type: "node", id: 2, lat: 37.75, lon: -122.44, tags: { name: "South Museum" } },
    { type: "node", id: 3, lat: 37.76, lon: -122.4, tags: { name: "East Museum" } },
  ];

  function mockOverpass(elements: Array<Record<string, unknown>>) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ elements }), { status: 200, headers: { "Content-Type": "application/json" } })),
    );
  }

  it("same nearest museum: keeps the seeker's Voronoi region, removes the rest", async () => {
    mockOverpass(museums);
    const seeker = { lat: 37.775, lng: -122.419 };
    const hider = { lat: 37.779, lng: -122.42 };
    const p = pending({ category: "matching", kind: "poi-match", at: seeker, params: { poiKey: "museum" } });
    const res = await computeAnswer(p, ctx(hider));
    expect(res.answer).toBe("yes");
    expect(res.detail).toContain("North Museum");
    expect(keptAt(res, 37.779, -122.42)).toBe(true);
    expect(keptAt(res, 37.75, -122.44)).toBe(false);
    expect(keptAt(res, 37.76, -122.4)).toBe(false);
    // Area rule: the exact Voronoi cell polygon of the seekers' nearest museum.
    expect(res.areaOps).toHaveLength(1);
    const op = res.areaOps![0];
    expect(op.kind).toBe("polygons");
    if (op.kind === "polygons") {
      expect(op.keepInside).toBe(true);
      expect(op.polygons[0][0].length).toBeGreaterThanOrEqual(3);
    }
  });

  it("different nearest museum: keeps everything except the seeker's region", async () => {
    mockOverpass(museums);
    const seeker = { lat: 37.775, lng: -122.419 };
    const hider = { lat: 37.752, lng: -122.441 };
    const p = pending({ category: "matching", kind: "poi-match", at: seeker, params: { poiKey: "museum" } });
    const res = await computeAnswer(p, ctx(hider));
    expect(res.answer).toBe("no");
    expect(res.negative).toBe(true);
    expect(res.detail).toContain("South Museum");
    expect(keptAt(res, 37.779, -122.42)).toBe(false);
    expect(keptAt(res, 37.752, -122.441)).toBe(true);
    expect(keptAt(res, 37.76, -122.4)).toBe(true);
  });

  it("returns a null answer and does not chop when no feature exists", async () => {
    mockOverpass([]);
    const p = pending({ category: "matching", kind: "poi-match", at: center, params: { poiKey: "aquarium" } });
    const res = await computeAnswer(p, ctx(center));
    expect(res.answer).toBe("null");
    expect(res.negative).toBe(false);
    expect(countKept(res.keep)).toBe(7056);
    expect(rewardFor(p, "expert", { ...res, negative: false })).toEqual({ draw: 2, keep: 1 });
  });

  it("measuring: closer keeps points nearer a museum than the seekers are", async () => {
    mockOverpass(museums);
    const seeker = { lat: 37.765, lng: -122.41 };
    const hider = { lat: 37.759, lng: -122.404 };
    const p = pending({ category: "measuring", kind: "poi-measure", at: seeker, params: { poiKey: "museum" } });
    const res = await computeAnswer(p, ctx(hider));
    expect(res.answer).toBe("closer");
    expect(keptAt(res, hider.lat, hider.lng)).toBe(true);
    expect(keptAt(res, 37.78, -122.45)).toBe(false);
    expect(res.areaOps?.[0]).toMatchObject({ kind: "buffer", keepInside: true, paths: [] });
    if (res.areaOps?.[0].kind === "buffer") expect(res.areaOps[0].points).toHaveLength(museums.length);
  });

  it("measuring: further keeps points farther from any museum than the seekers are", async () => {
    mockOverpass(museums);
    const seeker = { lat: 37.76, lng: -122.405 };
    const hider = { lat: 37.79, lng: -122.46 };
    const p = pending({ category: "measuring", kind: "poi-measure", at: seeker, params: { poiKey: "museum" } });
    const res = await computeAnswer(p, ctx(hider));
    expect(res.answer).toBe("further");
    expect(res.negative).toBe(true);
    expect(keptAt(res, hider.lat, hider.lng)).toBe(true);
    expect(keptAt(res, 37.76, -122.405)).toBe(false);
  });

  it("tentacles: names the nearest in-reach feature and clips to the radius", async () => {
    mockOverpass(museums);
    const seeker = { lat: 37.775, lng: -122.419 };
    const hider = { lat: 37.778, lng: -122.421 };
    const p = pending({ category: "tentacles", kind: "tentacle", at: seeker, params: { poiKey: "museum", radiusM: 2000, radiusLabel: "1.2 mi" } });
    const res = await computeAnswer(p, ctx(hider));
    expect(res.answer).toBe("named");
    expect(res.label).toBe("North Museum");
    expect(keptAt(res, hider.lat, hider.lng)).toBe(true);
    expect(keptAt(res, center.lat, center.lng)).toBe(true);
    expect(keptAt(res, 37.74, -122.42)).toBe(false);
    expect(keptAt(res, 37.76, -122.4)).toBe(false);
    expect(rewardFor(p, "standard", res)).toEqual({ draw: 4, keep: 2 });
    // Area rule: reach circle intersected with the target museum's Voronoi cell.
    expect(res.areaOps?.map((o) => o.kind)).toEqual(["radar", "polygons"]);
    expect(res.areaOps?.[0]).toMatchObject({ kind: "radar", keepInside: true });
  });

  it("tentacles: says not within reach when the hider is outside the radius", async () => {
    mockOverpass(museums);
    const seeker = { lat: 37.775, lng: -122.419 };
    const hider = { lat: 37.74, lng: -122.42 };
    const p = pending({ category: "tentacles", kind: "tentacle", at: seeker, params: { poiKey: "museum", radiusM: 1609, radiusLabel: "1 mi" } });
    const res = await computeAnswer(p, ctx(hider));
    expect(res.answer).toBe("outside");
    expect(keptAt(res, hider.lat, hider.lng)).toBe(true);
    expect(keptAt(res, seeker.lat, seeker.lng)).toBe(false);
    expect(res.areaOps).toEqual([{ kind: "radar", center: seeker, radiusM: 1609, keepInside: false }]);
  });

  it("nearest helpers agree on a simple layout", () => {
    const feats = [
      { id: "a", name: "A", lat: 0, lng: 0 },
      { id: "b", name: "B", lat: 0, lng: 1 },
    ];
    expect(nearestAmong(feats, { lat: 0, lng: 0.1 })).toBe(0);
    expect(nearestAmong(feats, { lat: 0, lng: 0.9 })).toBe(1);
    expect(nearestPoiToPoint(feats, { lat: 0, lng: 0.9 }).index).toBe(1);
  });
});

describe("auto-chopped map questions", () => {
  it("station name length compares the hider's station with the seekers' nearest station", async () => {
    const sts: TransitStation[] = [
      { id: "1", name: "Short", lat: 37.78, lng: -122.42, kind: "rail" },
      { id: "2", name: "Much longer name", lat: 37.76, lng: -122.43, kind: "rail" },
    ];
    const seeker = { lat: 37.78, lng: -122.42 };
    const hider = { lat: 37.76, lng: -122.43 };
    const p = pending({ category: "matching", kind: "station-name-length", at: seeker, params: {} });
    const res = await computeAnswer(p, ctx(hider, "imperial", sts));
    expect(res.answer).toBe("no");
    expect(res.keep(sts[0].lat, sts[0].lng, 0)).toBe(false);
    expect(res.keep(sts[1].lat, sts[1].lng, 1)).toBe(true);
  });

  it("transit line matching checks whether the seekers' nearest line stops at the hider", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              elements: [
                {
                  type: "relation",
                  id: 1,
                  tags: { route: "subway", name: "Metro M1: A → B" },
                  members: [
                    { type: "node", role: "stop", lat: 37.78, lon: -122.42 },
                    { type: "node", role: "stop", lat: 37.78, lon: -122.4 },
                    { type: "way", role: "", geometry: [{ lat: 37.78, lon: -122.42 }, { lat: 37.78, lon: -122.4 }] },
                  ],
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      ),
    );
    const seeker = { lat: 37.78, lng: -122.418 };
    const hider = { lat: 37.78, lng: -122.419 };
    const p = pending({ category: "matching", kind: "transit-line", at: seeker, params: {} });
    const res = await computeAnswer(p, ctx(hider));
    expect(res.answer).toBe("yes");
    expect(res.keep(hider.lat, hider.lng, 0)).toBe(true);
    expect(res.keep(37.76, -122.44, 1)).toBe(false);
    // Area rule: a 220 m vector buffer around the line's stop points.
    const op = res.areaOps?.[0];
    expect(op).toMatchObject({ kind: "buffer", keepInside: true, paths: [], radiusM: 220 });
    if (op?.kind === "buffer") expect(op.points).toHaveLength(2);
  });

  it("landmass matching compares which OSM island (or the mainland) each point is on", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              elements: [
                {
                  type: "relation",
                  id: 5,
                  tags: { place: "island", name: "Island X" },
                  members: [
                    {
                      type: "way",
                      role: "outer",
                      geometry: [
                        { lat: 37.779, lon: -122.421 },
                        { lat: 37.779, lon: -122.419 },
                        { lat: 37.781, lon: -122.419 },
                        { lat: 37.781, lon: -122.421 },
                        { lat: 37.779, lon: -122.421 },
                      ],
                    },
                  ],
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      ),
    );
    const seeker = { lat: center.lat, lng: center.lng };
    const hider = { lat: 37.78, lng: -122.42 }; // on Island X
    const p = pending({ category: "matching", kind: "landmass", at: seeker, params: {} });
    const res = await computeAnswer(p, ctx(hider));
    expect(res.answer).toBe("no");
    // Seekers are on the mainland; a No keeps the other landmass (Island X) and eliminates the mainland.
    expect(res.keep(seeker.lat, seeker.lng, 0)).toBe(false);
    expect(res.keep(hider.lat, hider.lng, 1)).toBe(true);
    // Area rule: the island polygons kept inside (mainland = outside all islands).
    expect(res.areaOps?.[0]).toMatchObject({ kind: "polygons", keepInside: true });
    if (res.areaOps?.[0].kind === "polygons") expect(res.areaOps[0].polygons.length).toBe(1);
  });

  it("metro tentacles outside reach shrink the possible area to outside the reach circle", async () => {
    const seeker = { lat: center.lat, lng: center.lng };
    const hider = { lat: center.lat + 0.08, lng: center.lng };
    const p = pending({ category: "tentacles", kind: "metro-tentacle", at: seeker, params: { radiusM: 2500, radiusLabel: "1.6 mi" } });
    const res = await computeAnswer(p, ctx(hider));
    expect(res.answer).toBe("outside");
    expect(res.areaOps).toEqual([{ kind: "radar", center: seeker, radiusM: 2500, keepInside: false }]);
  });

  it("body-of-water measuring stores a vector distance buffer around the water features", async () => {
    const lake = { lat: center.lat + 0.01, lng: center.lng };
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ elements: [{ type: "node", id: 77, lat: lake.lat, lon: lake.lng, tags: { natural: "water", name: "Test Lake" } }] }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      ),
    );
    const seeker = { lat: center.lat, lng: center.lng + 0.01 };
    const hider = { lat: center.lat + 0.004, lng: center.lng };
    const p = pending({ category: "measuring", kind: "water-measure", at: seeker, params: {} });
    const res = await computeAnswer(p, ctx(hider));
    expect(res.answer).toBe("closer");
    const op = res.areaOps?.[0];
    expect(op).toMatchObject({ kind: "buffer", keepInside: true, paths: [] });
    if (op?.kind === "buffer") {
      expect(op.points).toHaveLength(1);
      expect(op.radiusM).toBeGreaterThan(0);
    }
  });
});

describe("weather sampling", () => {
  const table: WeatherTable = {
    bounds,
    k: 2,
    values: {
      temperature: [10, 20, 10, 20],
      humidity: [50, 50, 50, 50],
      wind: [0, 0, 0, 0],
      rain: [0, 0, 0, 0],
      air: [20, 20, 20, 20],
    },
  };

  it("bilinearly interpolates a linear field", () => {
    const mid = sampleWeather(table, (bounds.south + bounds.north) / 2, (bounds.west + bounds.east) / 2, "temperature");
    expect(mid).toBeCloseTo(15, 6);
    expect(sampleWeather(table, bounds.south, bounds.west, "temperature")).toBeCloseTo(10, 6);
    expect(sampleWeather(table, bounds.north, bounds.east, "temperature")).toBeCloseTo(20, 6);
  });

  it("clamps points outside the bounds to the edge", () => {
    expect(sampleWeather(table, bounds.south - 5, bounds.west - 5, "temperature")).toBeCloseTo(10, 6);
    expect(sampleWeather(table, bounds.north + 5, bounds.east + 5, "temperature")).toBeCloseTo(20, 6);
  });

  it("formats values for both unit systems", () => {
    expect(weatherValueLabel("temperature", 10, "metric")).toBe("10°C");
    expect(weatherValueLabel("temperature", 10, "imperial")).toBe("50°F");
    expect(weatherValueLabel("wind", 10, "imperial")).toBe("6 mph");
    expect(weatherValueLabel("humidity", 53.6, "metric")).toBe("54%");
    expect(weatherValueLabel("air", 33.2, "metric")).toBe("33 EAQI");
  });

  it("turns a higher/lower weather answer into vector contour polygons, not a raster grid", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        // k = 8 → 64 points per request, row-major south→north, west→east.
        // Temperature rises linearly from 10°C at the west edge to 20°C at the east edge.
        const temps = Array.from({ length: 64 }, (_, i) => 10 + (10 * (i % 8)) / 7);
        const payload = String(url).includes("air-quality")
          ? Array.from({ length: 64 }, () => ({ current: { european_aqi: 30 } }))
          : Array.from({ length: 64 }, (_, i) => ({
              current: { temperature_2m: temps[i], relative_humidity_2m: 50, wind_speed_10m: 5, precipitation_probability: 0 },
            }));
        return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    const seeker = { lat: (bounds.south + bounds.north) / 2, lng: (bounds.west + bounds.east) / 2 };
    const hider = { lat: seeker.lat, lng: bounds.west + 0.75 * (bounds.east - bounds.west) };
    const p = pending({ category: "weather", kind: "weather", at: seeker, params: { weatherKey: "temperature" } });
    const res = await computeAnswer(p, ctx(hider));
    expect(res.answer).toBe("higher");
    const op = res.areaOps?.[0];
    expect(op?.kind).toBe("polygons");
    if (op?.kind === "polygons") {
      expect(op.keepInside).toBe(true);
      expect(op.polygons).toHaveLength(1);
      const loops = op.polygons[0];
      expect(loops.length).toBeGreaterThan(0);
      const lngs = loops.flat().map((q) => q.lng);
      // The warmer half of the board: east of the seekers' longitude (plus the tolerance margin).
      expect(Math.min(...lngs)).toBeGreaterThan(seeker.lng);
      expect(Math.max(...lngs)).toBeLessThan(bounds.east + 0.02);
      expect(Math.min(...loops.flat().map((q) => q.lat))).toBeLessThan(bounds.south + 0.01);
    }
  });
});
