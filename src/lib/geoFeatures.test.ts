import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bounds } from "../types";
import {
  clearGeoFeatureCaches,
  distanceToPathsMeters,
  fetchElevations,
  fetchLandmasses,
  fetchTransitLines,
  fetchWaterBodies,
  landmassAt,
  nearestTransitLine,
  nearestWaterBody,
  transitLineStopsAt,
} from "./geoFeatures";

const BOUNDS: Bounds = { south: 50.44, west: 30.5, north: 50.47, east: 30.56 };

function stubElements(elements: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ elements }), { status: 200, headers: { "Content-Type": "application/json" } })),
  );
}

function ring(south: number, west: number, north: number, east: number) {
  return [
    { lat: south, lon: west },
    { lat: south, lon: east },
    { lat: north, lon: east },
    { lat: north, lon: west },
    { lat: south, lon: west },
  ];
}

afterEach(() => {
  vi.unstubAllGlobals();
  clearGeoFeatureCaches();
});

describe("elevation lookup", () => {
  it("fetches elevations from Open-Meteo in chunks and caches them", async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      const u = new URL(String(url));
      const count = u.searchParams.get("latitude")!.split(",").length;
      return new Response(JSON.stringify({ elevation: Array.from({ length: count }, (_, i) => 100 + i) }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const pts = [{ lat: 50.45, lng: 30.52 }, { lat: 50.46, lng: 30.53 }];
    expect(await fetchElevations(pts)).toEqual([100, 101]);
    expect(await fetchElevations(pts)).toEqual([100, 101]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("transit line features", () => {
  it("groups direction relations into one line and checks whether it stops near a station", async () => {
    stubElements([
      {
        type: "relation",
        id: 1,
        tags: { route: "subway", name: "Metro M1: A → B" },
        members: [
          { type: "node", role: "stop", lat: 50.45, lon: 30.52 },
          { type: "node", role: "stop", lat: 50.46, lon: 30.53 },
          { type: "way", role: "", geometry: [{ lat: 50.45, lon: 30.52 }, { lat: 50.46, lon: 30.53 }] },
        ],
      },
      {
        type: "relation",
        id: 2,
        tags: { route: "subway", name: "Metro M1: B → A" },
        members: [
          { type: "node", role: "stop", lat: 50.46, lon: 30.53 },
          { type: "node", role: "stop", lat: 50.45, lon: 30.52 },
        ],
      },
      {
        type: "relation",
        id: 3,
        tags: { route: "tram", name: "Tram 7: Loop" },
        members: [{ type: "node", role: "stop", lat: 50.465, lon: 30.555 }],
      },
    ]);
    const lines = await fetchTransitLines(BOUNDS);
    expect(lines).toHaveLength(2);
    const metro = lines.find((l) => l.name === "Metro M1")!;
    expect(metro.kind).toBe("subway");
    expect(metro.points).toHaveLength(4);
    expect(nearestTransitLine(lines, { lat: 50.4501, lng: 30.5201 }).index).toBe(lines.indexOf(metro));
    expect(transitLineStopsAt(metro, { lat: 50.4501, lng: 30.5202 })).toBe(true);
    expect(transitLineStopsAt(metro, { lat: 50.44, lng: 30.5 })).toBe(false);
  });
});

describe("named bodies of water", () => {
  const elements = [
    { type: "way", id: 10, tags: { natural: "water", name: "Lake A" }, geometry: ring(50.45, 30.515, 50.452, 30.518) },
    { type: "way", id: 11, tags: { natural: "water", water: "pond", name: "Pond C" }, geometry: ring(50.461, 30.541, 50.462, 30.542) },
    { type: "way", id: 12, tags: { waterway: "river", name: "River B" }, geometry: [{ lat: 50.455, lon: 30.53 }, { lat: 50.46, lon: 30.535 }] },
    { type: "way", id: 13, tags: { waterway: "canal", name: "Canal D" }, geometry: [{ lat: 50.445, lon: 30.505 }, { lat: 50.446, lon: 30.506 }] },
    { type: "way", id: 14, tags: { leisure: "swimming_pool", name: "Pool" }, geometry: ring(50.45, 30.53, 50.451, 30.531) },
  ];

  it("includes lakes, rivers and ponds for body of water and excludes pools", async () => {
    stubElements(elements);
    const waters = await fetchWaterBodies(BOUNDS, false);
    const names = waters.map((w) => w.name).sort();
    expect(names).toEqual(["Canal D", "Lake A", "Pond C", "River B"]);
    const near = nearestWaterBody(waters, { lat: 50.4505, lng: 30.5165 });
    expect(waters[near.index].name).toBe("Lake A");
    expect(near.distanceM).toBeLessThan(100);
  });

  it("keeps only major water bodies for the major category", async () => {
    stubElements(elements);
    const waters = await fetchWaterBodies(BOUNDS, true);
    expect(waters.map((w) => w.name).sort()).toEqual(["Lake A", "River B"]);
  });
});

describe("landmass features", () => {
  it("maps points inside an OSM island to that island and other points to the surrounding landmass", async () => {
    stubElements([
      {
        type: "relation",
        id: 5,
        tags: { place: "island", name: "Island X" },
        members: [{ type: "way", role: "outer", geometry: ring(50.448, 30.51, 50.452, 30.515) }],
      },
      { type: "way", id: 6, tags: { place: "islet", name: "Islet Y" }, geometry: ring(50.46, 30.54, 50.461, 30.541) },
    ]);
    const features = await fetchLandmasses(BOUNDS);
    expect(features.map((f) => f.name)).toContain("Island X");
    expect(features.map((f) => f.name)).toContain("Islet Y");
    const island = landmassAt(features, { lat: 50.45, lng: 30.512 });
    const mainland = landmassAt(features, { lat: 50.445, lng: 30.505 });
    expect(island?.name).toBe("Island X");
    expect(mainland).not.toBeNull();
    expect(mainland?.id).not.toBe(island?.id);
  });

  it("splits land into separate landmasses along a river waterway", async () => {
    stubElements([
      {
        type: "way",
        id: 41,
        tags: { natural: "water", water: "river" },
        geometry: ring(50.40, 30.522, 50.50, 30.532), // a river crossing the board north-south
      },
    ]);
    const features = await fetchLandmasses(BOUNDS);
    const west = landmassAt(features, { lat: 50.455, lng: 30.51 });
    const east = landmassAt(features, { lat: 50.455, lng: 30.55 });
    const west2 = landmassAt(features, { lat: 50.465, lng: 30.505 });
    expect(west).not.toBeNull();
    expect(east).not.toBeNull();
    expect(west!.id).not.toBe(east!.id); // opposite banks of the river are different landmasses
    expect(west2!.id).toBe(west!.id); // same bank stays connected
  });

  it("measures point-to-path distance", () => {
    const d = distanceToPathsMeters({ lat: 50.45, lng: 30.52 }, [[{ lat: 50.45, lng: 30.51 }, { lat: 50.45, lng: 30.53 }]]);
    expect(d).toBeLessThan(5);
    expect(d).toBeGreaterThanOrEqual(0);
  });
});
