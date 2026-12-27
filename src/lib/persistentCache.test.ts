import { afterEach, describe, expect, it, vi } from "vitest";
import {
  persistentClear,
  persistentDelete,
  persistentGet,
  persistentResetMemory,
  persistentSet,
  persistentSetMany,
} from "./persistentCache";

function fakeStorage(maxValueLength = Infinity) {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (value.length > maxValueLength) throw new Error("QuotaExceededError");
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

describe("persistent map cache", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    persistentResetMemory();
  });

  it("keeps entries in browser storage so a fresh page (cleared memory) reads them back", () => {
    const storage = fakeStorage();
    vi.stubGlobal("localStorage", storage);
    persistentSet("poi", "golf-course|board", { features: [{ id: "node/1", name: "City Golf", lat: 1, lng: 2 }] });
    persistentResetMemory();
    expect(persistentGet<{ features: Array<{ name: string }> }>("poi", "golf-course|board")?.features[0].name).toBe("City Golf");
  });

  it("honours maxEntries and can delete or clear individual caches", () => {
    const storage = fakeStorage();
    vi.stubGlobal("localStorage", storage);
    persistentSet("stations", "a", [1], 2);
    persistentSet("stations", "b", [2], 2);
    persistentSet("stations", "c", [3], 2);
    expect(persistentGet("stations", "a")).toBeUndefined();
    expect(persistentGet("stations", "b")).toEqual([2]);
    expect(persistentGet("stations", "c")).toEqual([3]);
    persistentDelete("stations", "b");
    persistentResetMemory();
    expect(persistentGet("stations", "b")).toBeUndefined();
    expect(persistentGet("stations", "c")).toEqual([3]);
    persistentClear("stations");
    persistentResetMemory();
    expect(persistentGet("stations", "c")).toBeUndefined();
    expect(storage.data.size).toBe(0);
  });

  it("evicts the oldest entries on quota errors so new lookups still persist", () => {
    const storage = fakeStorage(70);
    vi.stubGlobal("localStorage", storage);
    persistentSet("poi", "old", "x".repeat(45));
    persistentResetMemory();
    persistentSet("poi", "new", "y".repeat(45));
    persistentResetMemory();
    expect(persistentGet("poi", "new")).toBe("y".repeat(45));
    expect(persistentGet("poi", "old")).toBeUndefined();
  });

  it("stores many elevation readings under one cache key", () => {
    const storage = fakeStorage();
    vi.stubGlobal("localStorage", storage);
    persistentSetMany("elevation", [
      ["50.4500,30.5200", 120],
      ["50.4600,30.5300", 135],
    ]);
    persistentResetMemory();
    expect(persistentGet("elevation", "50.4500,30.5200")).toBe(120);
    expect(persistentGet("elevation", "50.4600,30.5300")).toBe(135);
  });
});
