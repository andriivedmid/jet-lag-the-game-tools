import { describe, expect, it } from "vitest";
import {
  GRID_N,
  boundsFor,
  cellIndexAt,
  countCells,
  decodeMask,
  encodeMask,
  haversineMeters,
  makeCellCenters,
  voronoiCellPolygon,
} from "./geo";
import { pointInBoundary } from "./boundary";

describe("geo & board helpers", () => {
  it("creates square-ish bounds around a center", () => {
    const b = boundsFor({ lat: 37.7749, lng: -122.4194 }, 2.5);
    const latSpan = haversineMeters({ lat: b.south, lng: -122.4194 }, { lat: b.north, lng: -122.4194 });
    const lngSpan = haversineMeters({ lat: 37.7749, lng: b.west }, { lat: 37.7749, lng: b.east });
    expect(latSpan).toBeGreaterThan(4990);
    expect(latSpan).toBeLessThan(5010);
    expect(lngSpan).toBeGreaterThan(4990);
    expect(lngSpan).toBeLessThan(5010);
    expect((b.north - b.south) / 2).toBeCloseTo(2.5 / 111.195, 2);
  });

  it("round-trips the board mask through base64", () => {
    const cells = new Uint8Array(GRID_N * GRID_N);
    for (let i = 0; i < cells.length; i++) cells[i] = i % 3 === 0 ? 1 : 0;
    const encoded = encodeMask(cells);
    const decoded = decodeMask(encoded);
    expect(decoded.length).toBe(cells.length);
    expect(countCells(decoded)).toBe(countCells(cells));
    expect([...decoded.slice(0, 20)]).toEqual([...cells.slice(0, 20)]);
  });

  it("maps points to the containing cell and cell centres stay inside their cell", () => {
    const b = boundsFor({ lat: 51.5074, lng: -0.1278 }, 10);
    const { lats, lngs } = makeCellCenters(b, GRID_N);
    let inBounds = 0;
    for (let i = 0; i < lats.length; i++) {
      if (lats[i] >= b.south && lats[i] <= b.north && lngs[i] >= b.west && lngs[i] <= b.east) inBounds++;
    }
    expect(inBounds).toBe(GRID_N * GRID_N);
    const idx = cellIndexAt(b, GRID_N, { lat: 51.5074, lng: -0.1278 });
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(idx).toBeLessThan(GRID_N * GRID_N);
    // Top-left corner is row 0, col 0; bottom-right is the last index.
    expect(cellIndexAt(b, GRID_N, { lat: b.north - 0.001, lng: b.west + 0.001 })).toBe(0);
    expect(cellIndexAt(b, GRID_N, { lat: b.south + 0.001, lng: b.east - 0.001 })).toBe(GRID_N * GRID_N - 1);
  });

  it("clips exact Voronoi cells for point sites to the board bounds", () => {
    const b = boundsFor({ lat: 37.7749, lng: -122.4194 }, 2.5);
    const site = { lat: 37.775, lng: -122.419 };
    const others = [
      { lat: 37.78, lng: -122.41 },
      { lat: 37.77, lng: -122.43 },
      { lat: 37.769, lng: -122.418 },
    ];
    const cell = voronoiCellPolygon(site, others, b);
    expect(cell.length).toBeGreaterThanOrEqual(3);
    const rings = [{ outer: cell, holes: [] }];
    expect(pointInBoundary(rings, site)).toBe(true);
    // Every other site lies outside this cell; points on the site's side of each bisector are inside.
    for (const o of others) {
      expect(pointInBoundary(rings, o)).toBe(false);
      const nearSite = { lat: site.lat + (o.lat - site.lat) * 0.3, lng: site.lng + (o.lng - site.lng) * 0.3 };
      expect(pointInBoundary(rings, nearSite)).toBe(true);
      expect(pointInBoundary(rings, { lat: site.lat + (o.lat - site.lat) * 0.7, lng: site.lng + (o.lng - site.lng) * 0.7 })).toBe(false);
    }
    // Cell vertices never leave the board bounds.
    for (const p of cell) {
      expect(p.lat).toBeGreaterThanOrEqual(b.south - 1e-9);
      expect(p.lat).toBeLessThanOrEqual(b.north + 1e-9);
      expect(p.lng).toBeGreaterThanOrEqual(b.west - 1e-9);
      expect(p.lng).toBeLessThanOrEqual(b.east + 1e-9);
    }
  });
});
