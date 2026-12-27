import { describe, expect, it } from "vitest";
import type { LatLng } from "../types";
import {
  boundaryFromRelation,
  boundaryAreaKm2,
  boundaryBounds,
  combineBoundaries,
  padBounds,
  pointInBoundary,
  pointInRing,
  recommendGameSize,
  simplifyRing,
  sqMiFromSqKm,
  stitchWays,
  unionBoundaryFromRelations,
  type BoundaryMember,
  type BoundaryRing,
} from "./boundary";

function square(lat0: number, lng0: number, size: number, n = 4): LatLng[] {
  // n points per side, clockwise, not closed
  const pts: LatLng[] = [];
  for (let i = 0; i < n; i++) pts.push({ lat: lat0, lng: lng0 + (size * i) / n });
  for (let i = 0; i < n; i++) pts.push({ lat: lat0 + (size * i) / n, lng: lng0 + size });
  for (let i = 0; i < n; i++) pts.push({ lat: lat0 + size, lng: lng0 + size - (size * i) / n });
  for (let i = 0; i < n; i++) pts.push({ lat: lat0 + size - (size * i) / n, lng: lng0 });
  pts.push({ ...pts[0] }); // closed
  return pts;
}

const members = (ways: Array<{ pts: LatLng[]; role?: string }>): BoundaryMember[] =>
  ways.map((w) => ({
    type: "way",
    role: w.role ?? "outer",
    geometry: w.pts.map((p) => ({ lat: p.lat, lon: p.lng })),
  }));

describe("boundary geometry", () => {
  it("stitches open OSM ways into one closed ring, regardless of direction", () => {
    const squareRing = square(50.4, 30.5, 0.02, 3);
    const half = Math.floor(squareRing.length / 2);
    const a = squareRing.slice(0, half + 1);
    const b = squareRing.slice(half);
    // Split into three pieces and reverse one of them
    const b1 = b.slice(0, 3);
    const b2 = b.slice(2).reverse();
    const rings = stitchWays([b1, b2, a]);
    expect(rings).toHaveLength(1);
    expect(rings[0].length).toBe(squareRing.length - 1); // closed ring stored without a duplicated seam vertex
    expect(rings[0][0]).not.toEqual(rings[0][rings[0].length - 1]);
    // Rotating a closed ring is still the same boundary.
    const keys = new Set(rings[0].map((p) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`));
    for (const p of squareRing.slice(0, -1)) expect(keys.has(`${p.lat.toFixed(6)},${p.lng.toFixed(6)}`)).toBe(true);
  });

  it("assembles outer rings and holes, dropping remote islands far from the centre", () => {
    const center = { lat: 50.45, lng: 30.52 };
    const outer = square(50.40, 30.45, 0.10, 3);
    const hole = square(50.43, 30.48, 0.02, 2);
    const farIsland = square(50.85, 30.9, 0.02, 2); // ~48 km away, tiny
    const boundary = boundaryFromRelation(
      members([
        { pts: outer, role: "outer" },
        { pts: hole, role: "inner" },
        { pts: farIsland, role: "outer" },
      ]),
      center,
    );
    expect(boundary).not.toBeNull();
    expect(boundary!.rings).toHaveLength(1);
    expect(boundary!.rings[0].holes).toHaveLength(1);
    expect(boundary!.areaKm2).toBeGreaterThan(70);
    expect(boundary!.areaKm2).toBeLessThan(85);
    expect(pointInBoundary(boundary!.rings, { lat: 50.41, lng: 30.46 })).toBe(true);
    expect(pointInBoundary(boundary!.rings, { lat: 50.44, lng: 30.49 })).toBe(false); // inside hole
    expect(pointInBoundary(boundary!.rings, { lat: 50.86, lng: 30.91 })).toBe(false); // remote island dropped
    expect(pointInBoundary(boundary!.rings, { lat: 51.0, lng: 31.0 })).toBe(false);
    const b = boundaryBounds(boundary!.rings);
    expect(b.south).toBeCloseTo(50.40, 5);
    expect(b.north).toBeCloseTo(50.50, 5);
    const padded = padBounds(b, 0.035);
    expect(padded.north).toBeGreaterThan(b.north);
    expect(padded.west).toBeLessThan(b.west);
  });

  it("keeps an archipelago whose islands are all near the centre", () => {
    const center = { lat: 44.0, lng: 15.0 };
    const a = square(43.99, 14.99, 0.02, 2);
    const b = square(43.98, 15.03, 0.015, 2); // nearby island
    const boundary = boundaryFromRelation(members([{ pts: a }, { pts: b }]), center);
    expect(boundary!.rings).toHaveLength(2);
    expect(pointInBoundary(boundary!.rings, { lat: 43.985, lng: 15.035 })).toBe(true);
  });

  it("combines neighbouring municipality boundaries into one multi-polygon area", () => {
    const center = { lat: 50.45, lng: 30.52 };
    const west = boundaryFromRelation(members([{ pts: square(50.40, 30.45, 0.1, 2) }]), center)!;
    const east = boundaryFromRelation(members([{ pts: square(50.40, 30.56, 0.1, 2) }]), center)!;
    const combined = combineBoundaries([west, east])!;
    expect(combined.rings).toHaveLength(2);
    expect(combined.bounds.west).toBeCloseTo(30.45, 5);
    expect(combined.bounds.east).toBeCloseTo(30.66, 5);
    expect(combined.areaKm2).toBeGreaterThan(west.areaKm2 + east.areaKm2 - 1);
    expect(pointInBoundary(combined.rings, { lat: 50.45, lng: 30.50 })).toBe(true);
    expect(pointInBoundary(combined.rings, { lat: 50.45, lng: 30.60 })).toBe(true);
    // Gap between the two towns is not part of the board.
    expect(pointInBoundary(combined.rings, { lat: 50.45, lng: 30.555 })).toBe(false);
  });

  it("dissolves shared town borders into one clean outer boundary", () => {
    const west = members([{ pts: square(50.4, 30.45, 0.1, 2) }]);
    const east = members([{ pts: square(50.4, 30.55, 0.1, 2) }]);
    const merged = unionBoundaryFromRelations([west, east], { lat: 50.45, lng: 30.55 })!;
    expect(merged.rings).toHaveLength(1);
    expect(merged.rings[0].holes).toHaveLength(0);
    expect(merged.areaKm2).toBeGreaterThan(120);
    expect(merged.areaKm2).toBeLessThan(240);
    expect(pointInBoundary(merged.rings, { lat: 50.45, lng: 30.549 })).toBe(true); // used to be the border between towns
    expect(pointInBoundary(merged.rings, { lat: 50.45, lng: 30.6 })).toBe(true);
    // No leftover vertex along the internal shared border at the middle of the merged area.
    expect(merged.rings[0].outer.some((p) => Math.abs(p.lat - 50.45) < 1e-9 && Math.abs(p.lng - 30.55) < 1e-9)).toBe(false);
  });

  it("computes polygon area and point-in-ring correctly", () => {
    const outer = square(0, 0, 0.1, 1);
    expect(pointInRing(outer, { lat: 0.05, lng: 0.05 })).toBe(true);
    expect(pointInRing(outer, { lat: 0.15, lng: 0.05 })).toBe(false);
    const rings: BoundaryRing[] = [{ outer, holes: [square(0.04, 0.04, 0.02, 1)] }];
    const area = boundaryAreaKm2(rings);
    const outerKm2 = 0.1 * 111.195 * (0.1 * 111.195 * Math.cos((0.05 * Math.PI) / 180));
    const holeKm2 = 0.02 * 111.195 * (0.02 * 111.195 * Math.cos((0.05 * Math.PI) / 180));
    expect(area).toBeCloseTo(outerKm2 - holeKm2, 1);
    expect(sqMiFromSqKm(2.589988110336)).toBeCloseTo(1, 6);
  });

  it("simplifies a dense ring without changing its shape materially", () => {
    const dense = square(10, 10, 0.1, 40);
    const simple = simplifyRing(dense, 0.0005);
    expect(simple.length).toBeLessThan(dense.length / 4);
    expect(simple.length).toBeGreaterThanOrEqual(4);
    expect(pointInRing(simple, { lat: 10.05, lng: 10.05 })).toBe(true);
    expect(pointInRing(simple, { lat: 10.11, lng: 10.05 })).toBe(false);
  });
});

describe("automatic game size (rulebook principles)", () => {
  it("Small: 30–100 stations and 10–100 sq mi", () => {
    const r = recommendGameSize(47, 70);
    expect(r.size).toBe("small");
    expect(r.areaBand).toBe("small");
    expect(r.stationBand).toBe("small");
    expect(r.notes).toEqual([]);
  });

  it("Medium: Kyiv-sized city (≈324 sq mi) with a metro/rail network", () => {
    expect(recommendGameSize(324, 120).size).toBe("medium");
    const r = recommendGameSize(324, 65); // area pushes it to Medium even with fewer stations
    expect(r.size).toBe("medium");
    expect(r.areaBand).toBe("medium");
    expect(r.stationBand).toBe("small");
  });

  it("Large: dense transit network (500+ stations) or huge area (1,000+ sq mi)", () => {
    expect(recommendGameSize(607, 520).size).toBe("large"); // London-like: area medium, stations large
    expect(recommendGameSize(1500, 120).size).toBe("large"); // sprawling region low density
    expect(recommendGameSize(1200, 600).size).toBe("large");
  });

  it("uses the higher of the two bands for hybrid cases", () => {
    expect(recommendGameSize(40, 120).size).toBe("medium");
    expect(recommendGameSize(40, 520).size).toBe("large");
    expect(recommendGameSize(400, 520).size).toBe("large");
  });

  it("applies boundary values: 100 and 500 stations, 100 and 1,000 sq mi", () => {
    expect(recommendGameSize(99.9, 99).size).toBe("small");
    expect(recommendGameSize(100, 99).size).toBe("medium");
    expect(recommendGameSize(99, 100).size).toBe("medium");
    expect(recommendGameSize(999, 499).size).toBe("medium");
    expect(recommendGameSize(1000, 499).size).toBe("large");
    expect(recommendGameSize(999, 500).size).toBe("large");
  });

  it("warns when below the rulebook guidance", () => {
    const tiny = recommendGameSize(5, 12);
    expect(tiny.size).toBe("small");
    expect(tiny.notes.some((n) => n.includes("at least 30 stations"))).toBe(true);
    expect(tiny.notes.some((n) => n.includes("under 10 sq mi"))).toBe(true);
  });
});
