import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bounds, LatLng, PendingQuestion } from "../types";
import { boundsFor } from "./geo";
import { clearPoiCache, clearWeatherCache } from "./external";
import { computePreviewAreas } from "./previewAreas";

const center: LatLng = { lat: 37.7749, lng: -122.4194 };
const bounds: Bounds = boundsFor(center, 2.5);

function pending(over: Partial<PendingQuestion>): PendingQuestion {
  return {
    id: "q",
    defId: "test",
    mode: "standard",
    category: "matching",
    kind: "poi-match",
    group: "test",
    label: "test",
    icon: "❓",
    prompt: "test",
    at: center,
    askedAtSec: 0,
    repeatCount: 0,
    askKey: "test",
    params: {},
    ...over,
  };
}

const ctx = { bounds, seeker: center, stations: [] };

beforeEach(() => {
  clearPoiCache();
  clearWeatherCache();
});
afterEach(() => {
  vi.unstubAllGlobals();
  clearPoiCache();
  clearWeatherCache();
});

describe("answer-area previews", () => {
  it("radar shows a Yes disc region and a No outside region", async () => {
    const areas = await computePreviewAreas(pending({ kind: "radar", at: center, params: { radiusM: 1609 } }), ctx);
    expect(areas.map((a) => a.option)).toEqual(["Yes", "No"]);
    expect(areas[0].color).not.toBe(areas[1].color);
    expect(areas[0].ops[0]).toMatchObject({ kind: "radar", keepInside: true, radiusM: 1609 });
    expect(areas[1].ops[0]).toMatchObject({ kind: "radar", keepInside: false, radiusM: 1609 });
  });

  it("coordinate matching and thermometer also return complementary regions", async () => {
    const coord = await computePreviewAreas(pending({ kind: "coord-match", params: { axis: "lat" } }), ctx);
    expect(coord.map((a) => a.option)).toEqual(["Yes", "No"]);
    const thermo = await computePreviewAreas(
      pending({ kind: "thermometer", at: { lat: center.lat + 0.01, lng: center.lng }, from: center, params: {} }),
      ctx,
    );
    expect(thermo.map((a) => a.option)).toEqual(["Hotter", "Colder"]);
    expect(thermo[0].ops[0]).toMatchObject({ kind: "thermometer", keepHotter: true });
  });

  it("POI matching returns the seekers' nearest-Feature Voronoi cell as Yes and its outside as No", async () => {
    const elements = [
      { type: "node", id: 1, lat: 37.78, lon: -122.42, tags: { name: "North Museum" } },
      { type: "node", id: 2, lat: 37.75, lon: -122.44, tags: { name: "South Museum" } },
      { type: "node", id: 3, lat: 37.76, lon: -122.4, tags: { name: "East Museum" } },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ elements }), { status: 200, headers: { "Content-Type": "application/json" } })),
    );
    const areas = await computePreviewAreas(pending({ kind: "poi-match", params: { poiKey: "museum" } }), ctx);
    expect(areas.map((a) => a.option)).toEqual(["Yes · same", "No · different"]);
    const yes = areas[0].ops[0];
    const no = areas[1].ops[0];
    expect(yes).toMatchObject({ kind: "polygons", keepInside: true });
    expect(no).toMatchObject({ kind: "polygons", keepInside: false });
    if (yes.kind === "polygons") expect(yes.polygons[0][0].length).toBeGreaterThanOrEqual(3);
  });

  it("weather shows Higher / Lower / Equal contour regions for wind speed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        // 8x8 grid, wind rising west → east from 5 to 15 km/h.
        const winds = Array.from({ length: 64 }, (_, i) => 5 + (10 * (i % 8)) / 7);
        const payload = String(url).includes("air-quality")
          ? Array.from({ length: 64 }, () => ({ current: { european_aqi: 30 } }))
          : Array.from({ length: 64 }, (_, i) => ({
              current: { temperature_2m: 15, relative_humidity_2m: 50, wind_speed_10m: winds[i], precipitation_probability: 0 },
            }));
        return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    const seeker = { lat: (bounds.south + bounds.north) / 2, lng: (bounds.west + bounds.east) / 2 };
    const areas = await computePreviewAreas(pending({ kind: "weather", at: seeker, params: { weatherKey: "wind" } }), {
      ...ctx,
      seeker,
    });
    expect(areas.map((a) => a.option)).toEqual(["Higher", "Lower", "Equal"]);
    for (const a of areas) {
      const op = a.ops[0];
      expect(op.kind).toBe("polygons");
      if (op.kind === "polygons") {
        expect(op.keepInside).toBe(true);
        expect(op.polygons[0].length).toBeGreaterThan(0);
      }
    }
  });
});
