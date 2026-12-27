import { afterEach, describe, expect, it, vi } from "vitest";
import {
  adminDivisionFor,
  clearAdminCaches,
  clearPoiCache,
  clearStationCache,
  fetchAdminGeometries,
  fetchPointAdmins,
  fetchPois,
  fetchStationAdmins,
  fetchTransitStations,
  runOverpass,
  isInactiveStation,
  normalizeStations,
  stationKind,
  stationQuery,
  tramServiceOf,
  type OverpassElement,
} from "./external";
import type { AdminArea, Bounds, TransitStation } from "../types";

function el(id: number, lat: number, lng: number, tags: Record<string, string>): OverpassElement {
  return { type: "node", id, lat, lon: lng, tags };
}

describe("station classification", () => {
  it("classifies metro, tram/light-rail, train and other modes from OSM tags", () => {
    expect(stationKind({ railway: "station", station: "subway", subway: "yes" })).toBe("subway");
    expect(stationKind({ railway: "subway" })).toBe("subway");
    expect(stationKind({ railway: "tram_stop", tram: "yes" })).toBe("tram");
    expect(stationKind({ railway: "tram_stop", tram: "yes", light_rail: "yes" })).toBe("tram");
    expect(stationKind({ railway: "station", station: "light_rail", light_rail: "yes" })).toBe("tram");
    expect(stationKind({ railway: "halt", station: "light_rail" })).toBe("tram");
    expect(stationKind({ railway: "station", station: "tram" })).toBe("tram");
    expect(stationKind({ railway: "halt", tram: "yes" })).toBe("tram");
    expect(stationKind({ railway: "station", tram: "yes", train: "yes" })).toBe("rail");
    expect(stationKind({ railway: "station", train: "yes" })).toBe("rail");
    expect(stationKind({ railway: "halt" })).toBe("rail");
    expect(stationKind({ station: "funicular", railway: "station" })).toBe("other");
    expect(stationKind({ amenity: "bus_station", bus: "yes" })).toBe("bus");
    expect(stationKind({ highway: "bus_stop" })).toBe("bus");
    expect(stationKind({ highway: "bus_stop", public_transport: "platform", bus: "yes" })).toBe("bus");
    // A shared tram/bus stop still counts as a tram stop, not a bus stop.
    expect(stationKind({ railway: "tram_stop", highway: "bus_stop", tram: "yes" })).toBe("tram");
    expect(stationKind({ amenity: "ferry_terminal", station: "ferry" })).toBe("ferry");
    expect(stationKind({ aerialway: "station", railway: "station" })).toBe("aerial");
  });

  it("distinguishes express/light-rail tram stations from ordinary street tram stops", () => {
    expect(tramServiceOf({ railway: "station", station: "light_rail" })).toBe("express");
    expect(tramServiceOf({ railway: "tram_stop", light_rail: "yes" })).toBe("express");
    expect(tramServiceOf({ railway: "tram_stop", tram: "yes" })).toBe("street");
    expect(tramServiceOf({ railway: "tram_stop", station: "tram" })).toBe("street");
    expect(tramServiceOf({ railway: "station", station: "tram" })).toBe("express");
  });

  it("flags construction, disused, proposed and abandoned stations", () => {
    expect(isInactiveStation({ railway: "construction", station: "subway", construction: "station" })).toBe(true);
    expect(isInactiveStation({ railway: "station", station: "subway", disused: "yes" })).toBe(true);
    expect(isInactiveStation({ railway: "proposed", station: "train" })).toBe(true);
    expect(isInactiveStation({ railway: "station", station: "tram", proposed: "station" })).toBe(true);
    expect(isInactiveStation({ railway: "station", station: "subway", subway: "yes" })).toBe(false);
    expect(isInactiveStation({ railway: "tram_stop", tram: "yes", disused: "no" })).toBe(false);
  });
});

describe("station normalization and deduplication", () => {
  const KYIV = { lat: 50.402, lng: 30.558 };

  it("keeps metro, rail and tram stations at the same interchange as distinct stations", () => {
    const elements: OverpassElement[] = [
      // Vydubychi-like interchange: metro station, rail halt ~80 m away, tram stop nearby.
      el(1, 50.402093, 30.558446, { railway: "station", station: "subway", subway: "yes", name: "Видубичі", operator: "Київський метрополітен" }),
      el(2, 50.402824, 30.55841, { railway: "halt", train: "yes", name: "Видубичі", operator: "Укрзалізниця" }),
      el(3, 50.40194, 30.5586, { railway: "tram_stop", tram: "yes", name: "Видубичі", operator: "Київпастранс" }),
    ];
    const { stations } = normalizeStations(elements, KYIV, 5, false);
    expect(stations).toHaveLength(3);
    expect(stations.map((s) => s.kind).sort()).toEqual(["rail", "subway", "tram"]);
    expect(stations.find((s) => s.kind === "subway")?.name).toBe("Видубичі");
    expect(stations.find((s) => s.kind === "rail")?.name).toBe("Видубичі");
    expect(stations.find((s) => s.kind === "tram")?.name).toBe("Видубичі");
  });

  it("does not let a train or funicular station swallow a nearby metro or tram stop", () => {
    const elements: OverpassElement[] = [
      el(10, 50.4477, 30.5229, { railway: "station", station: "funicular", name: "Lower station" }),
      el(11, 50.4478, 30.5230, { railway: "station", station: "subway", subway: "yes", name: "Poshtova Ploshcha" }),
      el(20, 50.44397, 30.44222, { railway: "station", station: "light_rail", light_rail: "yes", name: "Industrialna" }),
      el(21, 50.4442, 30.4424, { railway: "station", train: "yes", name: "Vagonne Depo" }),
      el(30, 50.48329, 30.57377, { railway: "station", station: "light_rail", name: "Raiduzhnyi" }),
      el(31, 50.48331, 30.57377, { railway: "halt", train: "yes", name: "Raiduzhnyi" }),
    ];
    const { stations } = normalizeStations(elements, { lat: 50.46, lng: 30.5 }, 10, false);
    expect(stations.filter((s) => s.kind === "subway").map((s) => s.name)).toEqual(["Poshtova Ploshcha"]);
    expect(stations.filter((s) => s.kind === "tram").map((s) => s.name).sort()).toEqual(["Industrialna", "Raiduzhnyi"]);
    expect(stations.filter((s) => s.kind === "rail").map((s) => s.name).sort()).toEqual(["Raiduzhnyi", "Vagonne Depo"]);
    expect(stations.filter((s) => s.kind === "other").map((s) => s.name)).toEqual(["Lower station"]);
  });

  it("keeps an express tram station separate from a nearby street tram stop", () => {
    const elements: OverpassElement[] = [
      el(1, 50.45, 30.52, { railway: "station", station: "light_rail", light_rail: "yes", name: "Politekhnichna" }),
      el(2, 50.4501, 30.52005, { railway: "tram_stop", tram: "yes", name: "Street stop" }), // ~13 m away
    ];
    const { stations } = normalizeStations(elements, { lat: 50.45, lng: 30.52 }, 5, false);
    expect(stations).toHaveLength(2);
    expect(stations.map((s) => s.tramService).sort()).toEqual(["express", "street"]);
  });

  it("merges same-kind duplicates within 120 m and keeps distinct tram stops", () => {
    const elements: OverpassElement[] = [
      el(1, 50.45, 30.52, { railway: "tram_stop", tram: "yes" }), // unnamed
      el(2, 50.45005, 30.52002, { railway: "tram_stop", tram: "yes", name: "Named stop" }), // 6 m away
      el(3, 50.4525, 30.52, { railway: "tram_stop", tram: "yes", name: "Another stop" }), // ~278 m away
    ];
    const { stations } = normalizeStations(elements, { lat: 50.45, lng: 30.52 }, 5, false);
    expect(stations).toHaveLength(2);
    expect(stations.map((s) => s.name).sort()).toEqual(["Another stop", "Named stop"]);
    expect(stations.every((s) => s.kind === "tram")).toBe(true);
  });

  it("keeps local bus stops and merges same-direction/duplicate stop elements", () => {
    const elements: OverpassElement[] = [
      el(1, 50.45, 30.52, { highway: "bus_stop", name: "Stop A" }),
      el(2, 50.45005, 30.52005, { highway: "bus_stop", public_transport: "platform", bus: "yes", name: "Stop A" }), // duplicate mapping
      el(3, 50.452, 30.52, { highway: "bus_stop", name: "Stop B" }), // separate stop ~222 m away
    ];
    const { stations } = normalizeStations(elements, { lat: 50.45, lng: 30.52 }, 5, false);
    expect(stations.map((s) => s.name).sort()).toEqual(["Stop A", "Stop B"]);
    expect(stations.every((s) => s.kind === "bus")).toBe(true);
  });

  it("drops stations that are under construction or only proposed", () => {
    const elements: OverpassElement[] = [
      el(1, 50.45, 30.52, { railway: "construction", station: "subway", construction: "station", name: "Lvivska Brama" }),
      el(2, 50.4501, 30.5234, { railway: "station", station: "subway", subway: "yes", name: "Khreschatyk" }),
      el(3, 50.451, 30.524, { railway: "proposed", station: "subway", proposed: "station", name: "Planned" }),
      el(4, 50.452, 30.525, { railway: "tram_stop", tram: "yes", disused: "yes", name: "Old stop" }),
    ];
    const { stations } = normalizeStations(elements, { lat: 50.45, lng: 30.52 }, 5, false);
    expect(stations.map((s) => s.name)).toEqual(["Khreschatyk"]);
  });
});

describe("large-city station loading", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearStationCache();
  });

  it("never lets thousands of bus stops crowd out rail/metro stations at the board cap", () => {
    const center = { lat: 40.7128, lng: -74.006 };
    const elements: OverpassElement[] = [];
    let id = 1;
    for (let r = 0; r < 52; r++) {
      for (let c = 0; c < 60; c++) {
        elements.push(el(id++, center.lat + (r - 25.5) * 0.003, center.lng + (c - 29.5) * 0.003, { highway: "bus_stop", name: `Bus ${r}-${c}` }));
      }
    }
    // A far-away subway station would previously be cut off by 3000+ nearer bus stops.
    elements.push(el(id++, center.lat + 0.4, center.lng, { railway: "station", station: "subway", subway: "yes", name: "Far Rockaway-ish" }));
    const { stations, truncated } = normalizeStations(elements, center, 60, false);
    expect(truncated).toBe(true);
    expect(stations).toHaveLength(3000);
    expect(stations.some((s) => s.name === "Far Rockaway-ish" && s.kind === "subway")).toBe(true);
    expect(stations.filter((s) => s.kind === "bus")).toHaveLength(2999);
  });

  it("fetches core stations and bus stops separately, so all core stations survive even when bus stops fail", async () => {
    const center = { lat: 40.6128, lng: -73.906 };
    const bounds: Bounds = { south: center.lat - 0.6, west: center.lng - 0.6, north: center.lat + 0.6, east: center.lng + 0.6 };
    const subway = { type: "node", id: 900, lat: center.lat + 0.35, lon: center.lng, tags: { railway: "station", station: "subway", subway: "yes", name: "Coney Island" } };
    const bus = { type: "node", id: 901, lat: center.lat, lon: center.lng, tags: { highway: "bus_stop", name: "Bus Stop" } };
    const queries: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: { body?: string }) => {
        const body = decodeURIComponent(String(init?.body ?? ""));
        queries.push(body);
        if (body.includes('["highway"="bus_stop"]')) {
          // Simulate the optional bus-stop query failing on every mirror.
          return new Response("upstream error", { status: 500 });
        }
        return new Response(JSON.stringify({ elements: [subway] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    const res = await fetchTransitStations(center, 45, bounds);
    expect(res.stations.map((s) => s.name)).toContain("Coney Island");
    expect(res.stations.some((s) => s.kind === "bus")).toBe(false);
    expect(res.truncated).toBe(true); // bus lookup unavailable, core still loaded
    expect(queries.some((q) => q.includes('["highway"="bus_stop"]'))).toBe(true);
    expect(queries.some((q) => q.includes('["railway"~"^(station|halt)$"]') && !q.includes('["highway"="bus_stop"]'))).toBe(true);
    expect(bus).toBeDefined();
  });
});

describe("Overpass selectors", () => {
  const bounds = { south: 50.2, west: 30.2, north: 50.6, east: 30.9 };

  it("loads tram stops and local bus stops for the board", () => {
    const query = stationQuery(bounds);
    expect(query).toContain('nwr["railway"="tram_stop"]');
    expect(query).toContain('nwr["railway"~"^(station|halt)$"]');
    expect(query).toContain('nwr["station"~"^(subway|light_rail|tram|train|monorail|ferry)$"]');
    expect(query).toContain('nwr["highway"="bus_stop"]');
    expect(query).toContain('nwr["public_transport"~"^(platform|stop_position)$"]["bus"="yes"]');
    expect(query).toContain("out center 15000");
  });
});

function boxRing(south: number, west: number, north: number, east: number) {
  return [
    { lat: south, lon: west },
    { lat: south, lon: east },
    { lat: north, lon: east },
    { lat: north, lon: west },
    { lat: south, lon: west },
  ];
}

function adminRelation(id: number, level: number, name: string, ring: Array<{ lat: number; lon: number }>) {
  return {
    type: "relation",
    id,
    tags: { boundary: "administrative", admin_level: String(level), name },
    members: [{ type: "way", role: "outer", geometry: ring }],
  };
}

function areaElement(area: AdminArea) {
  return { type: "area", id: Number(area.id), tags: { admin_level: String(area.level), name: area.name } };
}

describe("administrative divisions from local boundary geometry", () => {
  const bounds: Bounds = { south: 37.74, west: -122.46, north: 37.81, east: -122.37 };
  const stations: TransitStation[] = [
    { id: "node/1", name: "Alpha", lat: 37.78, lng: -122.42, kind: "subway" },
    { id: "node/2", name: "Beta", lat: 37.76, lng: -122.43, kind: "tram" },
  ];
  const COUNTRY: AdminArea = { level: 2, id: "3600000002", name: "Countryland" };
  const STATE: AdminArea = { level: 4, id: "3600000003", name: "State" };
  const COUNTY_A: AdminArea = { level: 6, id: "3600000600", name: "County A" };
  const COUNTY_B: AdminArea = { level: 6, id: "3600000601", name: "County B" };

  afterEach(() => {
    vi.unstubAllGlobals();
    clearAdminCaches();
  });

  it("assigns stations from polygons, applies enclosing areas, and fetches missing preview geometry", async () => {
    const relations = [
      adminRelation(600, 6, "County A", boxRing(37.775, -122.425, 37.785, -122.415)),
      adminRelation(601, 6, "County B", boxRing(37.755, -122.435, 37.765, -122.425)),
      adminRelation(2, 2, "Countryland", boxRing(37.70, -122.50, 37.85, -122.30)),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: { body?: string }) => {
        const body = decodeURIComponent(String(init?.body ?? ""));
        const elements = body.includes("is_in(")
          ? [COUNTRY, STATE, COUNTY_A].map(areaElement)
          : body.includes('["boundary"')
            ? relations.filter((r) => r.id !== 2) // Countryland's border doesn't touch the board bbox
            : relations;
        return new Response(JSON.stringify({ elements }), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );

    const admins = await fetchStationAdmins(stations, bounds);
    expect(admins[0]?.map((a) => a.name).sort()).toEqual(["Countryland", "County A", "State"]);
    expect(admins[1]?.map((a) => a.name).sort()).toEqual(["Countryland", "County B", "State"]);
    expect(adminDivisionFor(admins[0], 2)?.name).toBe("County A");
    expect(adminDivisionFor(admins[1], 2)?.name).toBe("County B");
    expect(adminDivisionFor(admins[0], 0)?.name).toBe("Countryland");

    // Countryland's border did not touch the board scan, so preview geometry is fetched by relation id.
    const geoms = await fetchAdminGeometries([COUNTRY, COUNTY_A], { lat: 37.772, lng: -122.419 });
    expect(geoms[COUNTRY.id]?.length).toBeGreaterThan(0);
    expect(geoms[COUNTY_A.id]?.length).toBeGreaterThan(0);
  });

  it("resolves admins for a moved hideout or seeker locally from the cached board scan", async () => {
    const relations = [
      adminRelation(600, 6, "County A", boxRing(37.775, -122.425, 37.785, -122.415)),
      adminRelation(601, 6, "County B", boxRing(37.755, -122.435, 37.765, -122.425)),
      adminRelation(2, 2, "Countryland", boxRing(37.70, -122.50, 37.85, -122.30)),
    ];
    const fetchMock = vi.fn(async (_url: unknown, init?: { body?: string }) => {
      const body = decodeURIComponent(String(init?.body ?? ""));
      const elements = body.includes("is_in(")
        ? [COUNTRY, STATE, COUNTY_A].map(areaElement)
        : relations.filter((r) => r.id !== 2);
      return new Response(JSON.stringify({ elements }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    await fetchStationAdmins(stations, bounds);
    const callsAfterScan = fetchMock.mock.calls.length;

    // Moving the hideout to either station, or the seeker to any point inside the scanned
    // area, must not hit Overpass again.
    const atA = await fetchPointAdmins({ lat: 37.78, lng: -122.42 });
    const atB = await fetchPointAdmins({ lat: 37.76, lng: -122.43 });
    expect(atA.map((a) => a.name).sort()).toEqual(["Countryland", "County A", "State"]);
    expect(atB.map((a) => a.name).sort()).toEqual(["Countryland", "County B", "State"]);
    expect(fetchMock.mock.calls.length).toBe(callsAfterScan);
  });
});

describe("POI search beyond the board", () => {
  const bounds: Bounds = { south: 37.76, west: -122.43, north: 37.78, east: -122.41 };
  const airport = { type: "node", id: 42, lat: 37.77, lon: -122.2, tags: { name: "Bay Airport", iata: "BAY", aeroway: "aerodrome" } };

  function mockAirportByBbox() {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: { body?: string }) => {
        const body = decodeURIComponent(String(init?.body ?? ""));
        const m = body.match(/\((-?\d+\.\d+),(-?\d+\.\d+),(-?\d+\.\d+),(-?\d+\.\d+)\)/);
        let elements: unknown[] = [];
        if (m) {
          const [south, west, north, east] = m.slice(1).map(Number);
          if (airport.lat >= south && airport.lat <= north && airport.lon >= west && airport.lon <= east) elements = [airport];
        }
        return new Response(JSON.stringify({ elements }), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    clearPoiCache();
  });

  it("finds an airport outside the board when it is the nearest airport for the board", async () => {
    mockAirportByBbox();
    const res = await fetchPois("airport", bounds);
    expect(res.features.map((f) => f.name)).toContain("Bay Airport");
  });

  it("fetches every POI within a Tentacles reach even when it lies outside the board", async () => {
    // Seekers stand inside the board; the museum lies just outside it but within reach.
    const reachBounds: Bounds = { south: 37.76, west: -122.43, north: 37.78, east: -122.40 };
    const poi = { type: "node", id: 7, lat: 37.77, lon: -122.38, tags: { name: "Reach Museum", tourism: "museum" } };
    const fetchMock = vi.fn(async (_url: unknown, init?: { body?: string }) => {
      const body = decodeURIComponent(String(init?.body ?? ""));
      const m = body.match(/\((-?\d+\.\d+),(-?\d+\.\d+),(-?\d+\.\d+),(-?\d+\.\d+)\)/);
      const elements: unknown[] = [];
      if (m) {
        const [south, west, north, east] = m.slice(1).map(Number);
        if (poi.lat >= south && poi.lat <= north && poi.lon >= west && poi.lon <= east) elements.push(poi);
      }
      return new Response(JSON.stringify({ elements }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const res = await fetchPois("museum", reachBounds, false, { reach: { center: { lat: 37.77, lng: -122.41 }, radiusM: 3000 } });
    expect(res.features.map((f) => f.name)).toContain("Reach Museum");
    // Moving the seekers within the board reuses the cached reach lookup.
    const calls = fetchMock.mock.calls.length;
    const moved = await fetchPois("museum", reachBounds, false, { reach: { center: { lat: 37.765, lng: -122.415 }, radiusM: 3000 } });
    expect(moved.features.map((f) => f.name)).toContain("Reach Museum");
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it("does not refetch golf courses when the seekers move inside the board", async () => {
    const elements = [{ type: "node", id: 5, lat: 37.77, lon: -122.42, tags: { name: "City Golf", leisure: "golf_course" } }];
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ elements }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const first = await fetchPois("golf-course", bounds, false, { points: [{ lat: 37.765, lng: -122.42 }] });
    const calls = fetchMock.mock.calls.length;
    const second = await fetchPois("golf-course", bounds, false, { points: [{ lat: 37.775, lng: -122.415 }] });
    expect(second.features).toEqual(first.features);
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it("ignores zoo exhibits and clusters nearby parks into one feature", async () => {
    const parkBounds: Bounds = { south: 50.445, west: 30.45, north: 50.455, east: 30.47 };
    const elements = [
      { type: "way", id: 1, center: { lat: 50.4502, lon: 30.4661 }, tags: { leisure: "park" } },
      { type: "way", id: 2, center: { lat: 50.4503, lon: 30.4663 }, tags: { leisure: "park" } },
      { type: "way", id: 3, center: { lat: 50.4504, lon: 30.4665 }, tags: { leisure: "park" } },
      { type: "way", id: 4, center: { lat: 50.45025, lon: 30.4662 }, tags: { leisure: "park", attraction: "animal", name: "Southern Cassowary" } },
      { type: "way", id: 5, center: { lat: 50.448, lon: 30.455 }, tags: { leisure: "park", name: "Far Park" } },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ elements }), { status: 200, headers: { "Content-Type": "application/json" } })),
    );
    const res = await fetchPois("park", parkBounds);
    expect(res.features).toHaveLength(2);
    expect(res.features.map((f) => f.id)).not.toContain("way/4"); // zoo exhibit not a park
    expect(res.features.some((f) => f.name === "Far Park")).toBe(true);
    const cluster = res.features.find((f) => f.name !== "Far Park")!;
    expect(["way/1", "way/2", "way/3"]).toContain(cluster.id);
    expect(cluster.lat).toBeCloseTo((50.4502 + 50.4503 + 50.4504) / 3, 4);
  });
});

describe("cancelling in-flight Overpass lookups", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearStationCache();
  });

  function hangUntilAborted(signals: AbortSignal[], winnerFirst = false) {
    let calls = 0;
    return vi.fn((_url: unknown, init?: RequestInit) => {
      const sig = init?.signal;
      if (sig) signals.push(sig);
      const call = calls++;
      if (winnerFirst && call === 0) {
        return Promise.resolve(
          new Response(JSON.stringify({ elements: [{ type: "node", id: 1 }] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return new Promise<Response>((_resolve, reject) => {
        const abort = () => reject(new DOMException("Aborted", "AbortError"));
        if (!sig || sig.aborted) abort();
        else sig.addEventListener("abort", abort, { once: true });
      });
    });
  }

  it("aborts every Overpass mirror request when the abort signal fires", async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal("fetch", hangUntilAborted(signals));
    const ctrl = new AbortController();
    const p = runOverpass("[out:json];node;out;", 5000, { signal: ctrl.signal });
    ctrl.abort();
    await expect(p).rejects.toThrow(/Abort/i);
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((s) => s.aborted)).toBe(true);
  });

  it("cancels the losing mirror requests as soon as one mirror answers", async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal("fetch", hangUntilAborted(signals, true));
    const els = await runOverpass("[out:json];node;out;", 5000);
    expect(els).toHaveLength(1);
    expect(signals.length).toBeGreaterThan(1);
    expect(signals[0].aborted).toBe(false);
    expect(signals.slice(1).every((s) => s.aborted)).toBe(true);
  });

  it("stops a station search when cancelled and does not poison the cache for a retry", async () => {
    const signals: AbortSignal[] = [];
    let hang = true;
    const empty = () => new Response(JSON.stringify({ elements: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: unknown, init?: RequestInit) => {
        if (!hang) return Promise.resolve(empty());
        const sig = init?.signal;
        if (sig) signals.push(sig);
        return new Promise<Response>((_resolve, reject) => {
          const abort = () => reject(new DOMException("Aborted", "AbortError"));
          if (!sig || sig.aborted) abort();
          else sig.addEventListener("abort", abort, { once: true });
        });
      }),
    );
    const ctrl = new AbortController();
    const center = { lat: 50.1234, lng: 30.9876 };
    const bounds: Bounds = { south: 49.9, west: 30.6, north: 50.3, east: 31.3 };
    const first = fetchTransitStations(center, 2.5, bounds, false, ctrl.signal);
    ctrl.abort();
    await expect(first).rejects.toThrow(/Abort/i);
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((s) => s.aborted)).toBe(true);

    // The cancelled lookup removed its pending cache entry, so a later retry fetches again.
    hang = false;
    const retry = await fetchTransitStations(center, 2.5, bounds, false);
    expect(retry.stations).toEqual([]);
    expect(retry.truncated).toBe(false);
  });
});
