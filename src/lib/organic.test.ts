import { describe, expect, it } from "vitest";
import type { TransitStation } from "../types";
import { buildCutGeometry, buildImpossibleAreaRings, buildOrganicGeometry, chaikin, extractContours } from "./organic";
import { boundsFor } from "./geo";

function fillRect(n: number, x0: number, y0: number, x1: number, y1: number): Uint8Array {
  const a = new Uint8Array(n * n);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) a[y * n + x] = 1;
  return a;
}

describe("organic contours", () => {
  it("turns a filled square into one closed ring that stays inside the square's bounds", () => {
    const inside = fillRect(20, 4, 5, 14, 15);
    const rings = extractContours(inside, 20);
    expect(rings).toHaveLength(1);
    const ring = rings[0];
    expect(ring.length).toBeGreaterThanOrEqual(4);
    for (const [x, y] of ring) {
      expect(x).toBeGreaterThanOrEqual(3.5);
      expect(x).toBeLessThanOrEqual(16.5);
      expect(y).toBeGreaterThanOrEqual(3.5);
      expect(y).toBeLessThanOrEqual(16.5);
    }
  });

  it("detects holes: a filled frame produces an outer ring and an inner ring", () => {
    const inside = new Uint8Array(24 * 24);
    for (let y = 3; y <= 20; y++) {
      for (let x = 3; x <= 20; x++) {
        const hole = x >= 8 && x <= 15 && y >= 8 && y <= 15;
        if (!hole) inside[y * 24 + x] = 1;
      }
    }
    const rings = extractContours(inside, 24);
    expect(rings).toHaveLength(2);
    // One ring is smaller (the hole boundary).
    const lens = rings.map((r) => r.length).sort((a, b) => a - b);
    expect(lens[0]).toBeGreaterThan(4);
    expect(lens[1]).toBeGreaterThan(lens[0]);
  });

  it("finds two separate blobs as two rings", () => {
    const inside = new Uint8Array(30 * 30);
    for (let y = 4; y <= 8; y++) for (let x = 4; x <= 8; x++) inside[y * 30 + x] = 1;
    for (let y = 18; y <= 24; y++) for (let x = 18; x <= 24; x++) inside[y * 30 + x] = 1;
    expect(extractContours(inside, 30)).toHaveLength(2);
  });

  it("chaikin keeps straight edges straight and increases point count for curved corners", () => {
    const square: Array<[number, number]> = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    const smooth = chaikin(square, 2);
    expect(smooth.length).toBe(16);
    // Every point still lies within the original square.
    for (const [x, y] of smooth) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(10);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(10);
    }
    // No original sharp corner remains after smoothing.
    expect(smooth.some(([x, y]) => x === 0 && y === 0)).toBe(false);
  });
});

describe("zones geometry", () => {
  const center = { lat: 37.7749, lng: -122.4194 };
  const stations: TransitStation[] = [
    { id: "a", name: "A", lat: 37.78, lng: -122.42, kind: "rail" },
    { id: "b", name: "B", lat: 37.78, lng: -122.417, kind: "rail" },
    { id: "c", name: "C", lat: 37.769, lng: -122.425, kind: "rail" },
  ];

  it("only includes alive stations and produces a partial organic coverage", () => {
    const all = buildOrganicGeometry({ stations, alive: [true, true, true], center, radiusKm: 2.5, zoneRadiusM: 400 });
    expect(all.coverage).toBeGreaterThan(0.05);
    expect(all.coverage).toBeLessThan(0.95);
    expect(all.rings.length).toBeGreaterThanOrEqual(1);
    const one = buildOrganicGeometry({ stations, alive: [true, false, false], center, radiusKm: 2.5, zoneRadiusM: 400 });
    expect(one.coverage).toBeLessThan(all.coverage);
    const none = buildOrganicGeometry({ stations, alive: [false, false, false], center, radiusKm: 2.5, zoneRadiusM: 400 });
    expect(none.coverage).toBe(0);
    expect(none.rings).toHaveLength(0);
  });

  it("cuts dead zones but leaves still-open station zones out of the cut area", () => {
    const near: TransitStation[] = [
      { id: "a", name: "A", lat: 37.78, lng: -122.42, kind: "rail" },
      { id: "b", name: "B", lat: 37.781, lng: -122.42, kind: "bus" }, // ~111 m away, overlapping zone
    ];
    const deadOnly = buildOrganicGeometry({ stations: near, alive: [false, true], center, radiusKm: 2.5, zoneRadiusM: 400 });
    const cut = buildCutGeometry({ stations: near, alive: [true, false], center, radiusKm: 2.5, zoneRadiusM: 400 });
    expect(cut.coverage).toBeGreaterThan(0);
    expect(cut.coverage).toBeLessThan(deadOnly.coverage); // overlap with the alive station's zone is not cut
    expect(cut.rings.length).toBeGreaterThan(0);
  });

  it("renders radar impossible areas from the exact circle rule at high resolution", () => {
    const bounds = boundsFor(center, 2.5);
    const empty = buildImpossibleAreaRings({ bounds, center, radiusKm: 2.5, areaOps: [] });
    expect(empty.rings).toHaveLength(0);
    expect(empty.grid).toBe(1024);
    // Radar No: inside the 1-mile circle is impossible; outside (within the board) is possible.
    const outside = buildImpossibleAreaRings({
      bounds,
      center,
      radiusKm: 2.5,
      areaOps: [{ kind: "radar", center, radiusM: 1609.344, keepInside: false }],
    });
    expect(outside.rings.length).toBeGreaterThan(0);
    // Radar Yes: the board outside the circle is impossible.
    const inside = buildImpossibleAreaRings({
      bounds,
      center,
      radiusKm: 2.5,
      areaOps: [{ kind: "radar", center, radiusM: 1609.344, keepInside: true }],
    });
    expect(inside.rings.length).toBeGreaterThan(0);
  });

  it("reports full coverage when large zones blanket the whole circle", () => {
    const geo = buildOrganicGeometry({ stations: [stations[0]], alive: [true], center, radiusKm: 1, zoneRadiusM: 2000 });
    expect(geo.coverage).toBeGreaterThan(0.999);
  });
});
