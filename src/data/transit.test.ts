import { describe, expect, it } from "vitest";
import { DEFAULT_TRANSIT_TYPES, TRANSIT_FILTERS, matchesTransitTypes, normalizeTransitTypes, transitFilterLabel } from "./transit";

describe("transit type filter", () => {
  it("exposes trains, metro, trams, buses, ferries and other/aerial", () => {
    expect(TRANSIT_FILTERS.map((f) => f.label)).toEqual(["Trains", "Metro", "Trams", "Buses", "Ferries", "Aerial & other"]);
    expect(DEFAULT_TRANSIT_TYPES).toEqual(["rail", "subway", "tram", "bus", "ferry", "other"]);
    expect(transitFilterLabel("bus")).toBe("Buses");
  });

  it("defaults everything on and normalizes bad / old inputs", () => {
    expect(normalizeTransitTypes(undefined)).toEqual(DEFAULT_TRANSIT_TYPES);
    expect(normalizeTransitTypes([])).toEqual(DEFAULT_TRANSIT_TYPES);
    expect(normalizeTransitTypes(["aerial"])).toEqual(["other"]);
    expect(normalizeTransitTypes(["subway", "subway", "nonsense" as never, "rail"])).toEqual(["subway", "rail"]);
    expect(normalizeTransitTypes(["nonsense" as never])).toEqual(DEFAULT_TRANSIT_TYPES);
  });

  it("matches station kinds against selected types, folding aerial into other", () => {
    expect(matchesTransitTypes("rail", ["rail"])).toBe(true);
    expect(matchesTransitTypes("subway", ["rail"])).toBe(false);
    expect(matchesTransitTypes("bus", ["bus", "tram"])).toBe(true);
    expect(matchesTransitTypes("ferry", ["subway"])).toBe(false);
    expect(matchesTransitTypes("aerial", ["other"])).toBe(true);
    expect(matchesTransitTypes("other", ["other"])).toBe(true);
    expect(matchesTransitTypes("aerial", ["rail"])).toBe(false);
    // An undefined/empty filter behaves like "everything on" rather than disabling all stations.
    expect(matchesTransitTypes("subway", undefined)).toBe(true);
    expect(matchesTransitTypes("bus", [])).toBe(true);
  });
});
