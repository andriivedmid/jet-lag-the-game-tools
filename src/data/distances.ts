import type { DistanceOption, DistValue, GameSize, Units } from "../types";

export const RADAR_STANDARD: DistanceOption[] = [
  { id: "r-025", imperial: { label: "¼ mi", meters: 402.336 }, metric: { label: "500 m", meters: 500 } },
  { id: "r-05", imperial: { label: "½ mi", meters: 804.672 }, metric: { label: "1 km", meters: 1000 } },
  { id: "r-1", imperial: { label: "1 mi", meters: 1609.344 }, metric: { label: "2 km", meters: 2000 } },
  { id: "r-3", imperial: { label: "3 mi", meters: 4828.032 }, metric: { label: "5 km", meters: 5000 } },
  { id: "r-5", imperial: { label: "5 mi", meters: 8046.72 }, metric: { label: "10 km", meters: 10000 } },
  { id: "r-10", imperial: { label: "10 mi", meters: 16093.44 }, metric: { label: "15 km", meters: 15000 } },
  { id: "r-25", imperial: { label: "25 mi", meters: 40233.6 }, metric: { label: "40 km", meters: 40000 } },
  { id: "r-50", imperial: { label: "50 mi", meters: 80467.2 }, metric: { label: "80 km", meters: 80000 } },
  { id: "r-100", imperial: { label: "100 mi", meters: 160934.4 }, metric: { label: "160 km", meters: 160000 } },
];

export const RADAR_EXPERT: DistanceOption[] = [
  { id: "er-025", imperial: { label: "¼ mi", meters: 402.336 }, metric: { label: "500 m", meters: 500 } },
  { id: "er-05", imperial: { label: "½ mi", meters: 804.672 }, metric: { label: "1 km", meters: 1000 }, sizes: ["small", "medium"] },
  { id: "er-1", imperial: { label: "1 mi", meters: 1609.344 }, metric: { label: "2 km", meters: 2000 }, sizes: ["small", "medium"] },
  { id: "er-3", imperial: { label: "3 mi", meters: 4828.032 }, metric: { label: "5 km", meters: 5000 }, sizes: ["small", "medium"] },
  { id: "er-5s", imperial: { label: "5 mi", meters: 8046.72 }, metric: { label: "10 km", meters: 10000 }, sizes: ["small", "medium"] },
  { id: "er-5l", imperial: { label: "5 mi", meters: 8046.72 }, metric: { label: "10 km", meters: 10000 }, sizes: ["large"] },
  { id: "er-10", imperial: { label: "10 mi", meters: 16093.44 }, metric: { label: "15 km", meters: 15000 }, sizes: ["large"] },
  { id: "er-25", imperial: { label: "25 mi", meters: 40233.6 }, metric: { label: "40 km", meters: 40000 }, sizes: ["large"] },
  { id: "er-50", imperial: { label: "50 mi", meters: 80467.2 }, metric: { label: "80 km", meters: 80000 }, sizes: ["large"] },
];

export const THERMO_STANDARD: DistanceOption[] = [
  { id: "t-05", imperial: { label: "½ mi", meters: 804.672 }, metric: { label: "1 km", meters: 1000 } },
  { id: "t-3", imperial: { label: "3 mi", meters: 4828.032 }, metric: { label: "5 km", meters: 5000 } },
  { id: "t-10", imperial: { label: "10 mi", meters: 16093.44 }, metric: { label: "15 km", meters: 15000 }, sizes: ["medium", "large"] },
  { id: "t-50", imperial: { label: "50 mi", meters: 80467.2 }, metric: { label: "80 km", meters: 80000 }, sizes: ["large"] },
];

export const THERMO_EXPERT: DistanceOption[] = [
  { id: "et-2", imperial: { label: "2 mi", meters: 3218.688 }, metric: { label: "3 km", meters: 3000 }, sizes: ["small"] },
  { id: "et-5", imperial: { label: "5 mi", meters: 8046.72 }, metric: { label: "10 km", meters: 10000 }, sizes: ["small", "medium"] },
  { id: "et-10", imperial: { label: "10 mi", meters: 16093.44 }, metric: { label: "15 km", meters: 15000 }, sizes: ["medium"] },
  { id: "et-25", imperial: { label: "25 mi", meters: 40233.6 }, metric: { label: "40 km", meters: 40000 }, sizes: ["large"] },
  { id: "et-50", imperial: { label: "50 mi", meters: 80467.2 }, metric: { label: "80 km", meters: 80000 }, sizes: ["large"] },
];

export const TENTACLE_RADIUS_NEAR: DistanceOption = {
  id: "tent-near",
  imperial: { label: "1 mi", meters: 1609.344 },
  metric: { label: "2 km", meters: 2000 },
};

export const TENTACLE_RADIUS_FAR: DistanceOption = {
  id: "tent-far",
  imperial: { label: "15 mi", meters: 24140.16 },
  metric: { label: "25 km", meters: 25000 },
};

export function allDistanceOptions(): Record<string, DistanceOption> {
  const list = [...RADAR_STANDARD, ...RADAR_EXPERT, ...THERMO_STANDARD, ...THERMO_EXPERT, TENTACLE_RADIUS_NEAR, TENTACLE_RADIUS_FAR];
  return Object.fromEntries(list.map((d) => [d.id, d]));
}

export function optionApplies(opt: DistanceOption, size: GameSize): boolean {
  return !opt.sizes || opt.sizes.includes(size);
}

export function distValue(opt: DistanceOption, units: Units): DistValue {
  return opt[units];
}
