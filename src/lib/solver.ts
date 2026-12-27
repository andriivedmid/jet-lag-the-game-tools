import type {
  AdminArea,
  AnswerComputation,
  AreaOp,
  Bounds,
  Category,
  GameSize,
  LatLng,
  Mode,
  PendingQuestion,
  QuestionKind,
  TransitStation,
  Units,
  WeatherKey,
  WeatherTable,
} from "../types";
import { POI_META } from "../data/questions";
import {
  adminAreaKey,
  adminDivisionFor,
  fetchAdminGeometries,
  fetchPointAdmins,
  fetchPois,
  fetchStationAdmins,
  getWeatherTable,
  nearestAmong,
  nearestPoiToPoint,
  sampleWeather,
  weatherValueLabel,
} from "./external";
import {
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
import { formatDistanceMeters, haversineMeters, voronoiCellPolygon } from "./geo";
import { extractContours } from "./organic";

export interface SolverContext {
  bounds: Bounds;
  hider: LatLng;
  units: Units;
  mode: Mode;
  size: GameSize;
  stations: TransitStation[];
}

export function pendingUsesManualInput(p: Pick<PendingQuestion, "kind" | "params">): boolean {
  if (p.kind === "photo" || p.kind === "field-match" || p.kind === "field-measure") return true;
  if (p.kind === "tentacle" && !p.params.poiKey) return true;
  return false;
}

export interface ManualOption {
  value: string;
  label: string;
}

export function manualAnswerOptions(p: Pick<PendingQuestion, "kind" | "params">): ManualOption[] {
  if (p.kind === "photo") {
    return [
      { value: "photo", label: "Photo sent" },
      { value: "cannot", label: "Can't answer" },
    ];
  }
  if (p.kind === "field-match") {
    return [
      { value: "yes", label: "Yes, same" },
      { value: "no", label: "No, different" },
    ];
  }
  if (p.kind === "field-measure") {
    return [
      { value: "closer", label: "Closer" },
      { value: "further", label: "Further" },
    ];
  }
  if (p.kind === "tentacle" && !p.params.poiKey) {
    return [
      { value: "reach", label: "Within reach" },
      { value: "outside", label: "Not within reach" },
    ];
  }
  return [];
}

function positiveNegativeLabels(kind: QuestionKind): { positive: string; negative: string } {
  switch (kind) {
    case "radar":
    case "poi-match":
    case "coord-match":
    case "admin-match":
    case "field-match":
      return { positive: "Yes", negative: "No" };
    case "thermometer":
      return { positive: "Hotter", negative: "Colder" };
    case "poi-measure":
    case "water-measure":
    case "elevation-measure":
    case "admin-border":
    case "field-measure":
      return { positive: "Closer", negative: "Further" };
    default:
      return { positive: "Yes", negative: "No" };
  }
}

export function computeBaseReward(
  mode: Mode,
  category: Category,
  negative: boolean,
  rewardOverride?: { draw: number; keep: number },
): { draw: number; keep: number } {
  if (rewardOverride) return rewardOverride;
  if (mode === "expert") {
    if (category === "photo") return { draw: 1, keep: 1 };
    if (category === "weather") return { draw: 2, keep: 1 };
    return negative ? { draw: 4, keep: 2 } : { draw: 2, keep: 1 };
  }
  switch (category) {
    case "matching":
    case "measuring":
      return { draw: 3, keep: 1 };
    case "radar":
    case "thermometer":
      return { draw: 2, keep: 1 };
    case "tentacles":
      return { draw: 4, keep: 2 };
    case "photo":
      return { draw: 1, keep: 1 };
    case "weather":
      return { draw: 2, keep: 1 };
  }
}

export function rewardPreviewLines(_mode: Mode, p: Pick<PendingQuestion, "kind" | "category" | "mode">): { label: string; reward: string }[] {
  const lines: { label: string; reward: string }[] = [];
  const fmt = (r: { draw: number; keep: number }) => `draw ${r.draw}, keep ${r.keep}`;
  const m = p.mode ?? _mode;
  if (m === "expert") {
    if (p.category === "photo") {
      lines.push({ label: "Send a photo", reward: fmt({ draw: 1, keep: 1 }) });
      lines.push({ label: "Can't answer", reward: fmt({ draw: 2, keep: 1 }) });
      return lines;
    }
    if (p.category === "weather") {
      lines.push({ label: "Higher or lower", reward: fmt({ draw: 2, keep: 1 }) });
      return lines;
    }
    const labs = positiveNegativeLabels(p.kind);
    lines.push({ label: labs.positive, reward: fmt({ draw: 2, keep: 1 }) });
    lines.push({ label: labs.negative, reward: fmt({ draw: 4, keep: 2 }) });
    return lines;
  }
  if (p.category === "photo") return [{ label: "Photo or can't answer", reward: fmt({ draw: 1, keep: 1 }) }];
  const r = computeBaseReward("standard", p.category, false);
  lines.push({ label: "Answer", reward: fmt(r) });
  return lines;
}

function nullComput(poiKey: keyof typeof POI_META, keep: (lat: number, lng: number, i: number) => boolean, detail?: string): AnswerComputation {
  return {
    answer: "null",
    label: "Null",
    detail: detail ?? `No ${POI_META[poiKey].plural} on the board — that's a null answer. Null answers still earn cards.`,
    negative: false,
    keep,
  };
}

const keepAll = () => true;

function nullArea(detail: string): AnswerComputation {
  return { answer: "null", label: "Null", detail, negative: false, keep: keepAll };
}

/** Convert admin/landmass boundary rings into the polygon-set format used by AreaOp. */
function boundaryToPolygons(rings: Array<{ outer: LatLng[]; holes: LatLng[][] }>): LatLng[][][] {
  return rings.map((r) => [r.outer, ...r.holes]);
}

/**
 * Contour loops of a bilinear weather field (higher/lower than a threshold), sampled on a
 * fine grid inside the weather table and traced with marching squares. The loops are
 * stored in the exact polygon op and filled even-odd, so the overlay stays vector-crisp.
 */
function weatherRegionLoops(table: WeatherTable, metric: WeatherKey, threshold: number, higher: boolean): LatLng[][] {
  const k = table.k;
  if (!Number.isFinite(k) || k < 2) return [];
  const sub = 16;
  const n = k + (k - 1) * (sub - 1);
  const m = n + 2; // one-cell outside padding so regions touching the board edge close properly
  const inside = new Uint8Array(m * m);
  const { south, north, west, east } = table.bounds;
  for (let r = 0; r < n; r++) {
    const lat = south + ((north - south) * r) / (n - 1);
    for (let c = 0; c < n; c++) {
      const lng = west + ((east - west) * c) / (n - 1);
      const v = sampleWeather(table, lat, lng, metric);
      const ok = Number.isFinite(v) && (higher ? v > threshold : v < threshold);
      if (ok) inside[(r + 1) * m + (c + 1)] = 1;
    }
  }
  const loops = extractContours(inside, m, 0.01);
  const out: LatLng[][] = [];
  for (const loop of loops) {
    // extractContours treats grid entries as nodes at (c + 0.5, r + 0.5). Original sample
    // (rs, cs) sits at padded node (rs + 1, cs + 1), i.e. coordinate (cs + 1.5, rs + 1.5).
    const pts: LatLng[] = loop.map(([x, y]) => ({
      lat: south + (((y - 1.5) / (n - 1)) * (north - south)),
      lng: west + (((x - 1.5) / (n - 1)) * (east - west)),
    }));
    if (pts.length >= 3) out.push(pts);
  }
  return out;
}

function nearestStationByCoord<T extends { lat: number; lng: number }>(stations: T[], p: LatLng): T | null {
  let best: T | null = null;
  let bestD = Infinity;
  for (const s of stations) {
    const d = haversineMeters(s, p);
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

function ordinal(n: number): string {
  return n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`;
}

function describeDivision(area: AdminArea | null): string {
  return area ? `${area.name} (OSM level ${area.level})` : "none mapped";
}

export async function computeAnswer(
  pending: PendingQuestion,
  ctx: SolverContext,
  override?: string,
): Promise<AnswerComputation> {
  const { hider, bounds, units, mode, stations } = ctx;
  const at = pending.at;
  const p = pending.params;

  // ----- Manual answers -----------------------------------------------------
  if (pendingUsesManualInput(pending)) {
    if (!override) throw new Error("This question needs the hider's answer.");
    if (pending.kind === "photo") {
      if (override === "cannot") {
        return {
          answer: "cannot",
          label: "Can't answer",
          detail: "The hider says the subject isn't available in their hiding zone.",
          negative: false,
          keep: keepAll,
          rewardOverride: mode === "expert" ? { draw: 2, keep: 1 } : undefined,
        };
      }
      return {
        answer: "photo",
        label: "Photo sent",
        detail: `Photo requested: ${pending.label}. Photos don't auto-chop the board — use the clues in the picture.`,
        negative: false,
        keep: keepAll,
      };
    }
    if (pending.kind === "field-match") {
      const yes = override === "yes";
      return {
        answer: yes ? "yes" : "no",
        label: yes ? "Yes · same" : "No · different",
        detail: "Field question — verified by the hider on the ground. The board was not chopped automatically.",
        negative: !yes,
        keep: keepAll,
      };
    }
    if (pending.kind === "field-measure") {
      const closer = override === "closer";
      return {
        answer: closer ? "closer" : "further",
        label: closer ? "Closer" : "Further",
        detail: "Field question — verified by the hider on the ground. The board was not chopped automatically.",
        negative: !closer,
        keep: keepAll,
      };
    }
    if (pending.kind === "tentacle") {
      const reach = override === "reach";
      return {
        answer: reach ? "reach" : "outside",
        label: reach ? "Within reach" : "Not within reach",
        detail: "Field question — verified by the hider. The board was not chopped automatically.",
        negative: false,
        keep: keepAll,
      };
    }
  }

  // ----- Radar --------------------------------------------------------------
  if (pending.kind === "radar") {
    const R = p.radiusM ?? 0;
    const dH = haversineMeters(hider, at);
    const yes = dH <= R + 0.01;
    const keep = (lat: number, lng: number) => {
      const d = haversineMeters({ lat, lng }, at);
      return yes ? d <= R + 0.01 : d > R + 0.01;
    };
    return {
      answer: yes ? "yes" : "no",
      label: yes ? "Yes" : "No",
      detail: `Hider is ${formatDistanceMeters(dH, units)} from the seekers (radar ${p.radiusLabel ?? formatDistanceMeters(R, units)}).`,
      negative: !yes,
      keep,
      areaOps: [{ kind: "radar", center: { ...at }, radiusM: R, keepInside: yes }],
    };
  }

  // ----- Thermometer --------------------------------------------------------
  if (pending.kind === "thermometer") {
    const from = pending.from ?? at;
    const dPrev = haversineMeters(hider, from);
    const dNow = haversineMeters(hider, at);
    const hotter = dNow <= dPrev + 0.001;
    const keep = (lat: number, lng: number) => {
      const prev = haversineMeters({ lat, lng }, from);
      const now = haversineMeters({ lat, lng }, at);
      return hotter ? now <= prev + 0.001 : now > prev + 0.001;
    };
    return {
      answer: hotter ? "hotter" : "colder",
      label: hotter ? "Hotter" : "Colder",
      detail: `Hider was ${formatDistanceMeters(dPrev, units)} away, now ${formatDistanceMeters(dNow, units)} away.`,
      negative: !hotter,
      keep,
      areaOps: [{ kind: "thermometer", from: { ...from }, to: { ...at }, keepHotter: hotter }],
    };
  }

  // ----- Coordinates --------------------------------------------------------
  if (pending.kind === "coord-match") {
    const axis = p.axis ?? "lat";
    const bS = Math.floor(at[axis]);
    const bH = Math.floor(hider[axis]);
    const same = bS === bH;
    const deg = (v: number) => `${Math.floor(v)}° (${v.toFixed(2)}°)`;
    const keep = (lat: number, lng: number) => {
      const v = axis === "lat" ? lat : lng;
      return (Math.floor(v) === bS) === same;
    };
    return {
      answer: same ? "yes" : "no",
      label: same ? "Yes" : "No",
      detail: same
        ? `Both in the same ${axis === "lat" ? "latitude" : "longitude"} degree band (${deg(hider[axis])}).`
        : `Seekers: ${deg(at[axis])} · Hider: ${deg(hider[axis])}.`,
      negative: !same,
      keep,
      areaOps: [{ kind: "coord", axis, floor: bS, same }],
    };
  }

  // ----- Administrative divisions & country ---------------------------------
  if (pending.kind === "admin-match") {
    if (!stations.length) throw new Error("No transit stations are loaded for this board.");
    const rank = p.adminRank ?? 0;
    const [stationAdmins, seekerAdmins] = await Promise.all([fetchStationAdmins(stations, bounds), fetchPointAdmins(at)]);
    // The hider normally stands at a station: reuse that station's hierarchy. Otherwise look it up.
    let hiderAdmins: AdminArea[] | null = null;
    let hiderIdx = -1;
    let hiderBest = Infinity;
    for (let i = 0; i < stations.length; i++) {
      const d = haversineMeters(stations[i], hider);
      if (d < hiderBest) {
        hiderBest = d;
        hiderIdx = i;
      }
    }
    if (hiderIdx >= 0 && hiderBest < 8 && stationAdmins[hiderIdx]) hiderAdmins = stationAdmins[hiderIdx];
    if (!hiderAdmins) hiderAdmins = await fetchPointAdmins(hider);

    const hiderVal = adminDivisionFor(hiderAdmins, rank);
    const seekerVal = adminDivisionFor(seekerAdmins, rank);
    const same = adminAreaKey(hiderVal) === adminAreaKey(seekerVal);
    const stationVals = stationAdmins.map((h) => (h ? adminDivisionFor(h, rank) : null));
    const seekerKey = adminAreaKey(seekerVal);

    let detail: string;
    if (rank === 0) {
      if (!hiderVal && !seekerVal) detail = "No country boundary is mapped for either spot.";
      else if (same) detail = `Both in ${hiderVal!.name}.`;
      else detail = `Hider: ${hiderVal?.name ?? "none mapped"} · Seekers: ${seekerVal?.name ?? "none mapped"}.`;
    } else if (same) {
      detail = `Both in ${describeDivision(hiderVal)} — ${ordinal(rank)} administrative division.`;
    } else {
      detail = `${ordinal(rank)} admin division · Hider: ${describeDivision(hiderVal)} · Seekers: ${describeDivision(seekerVal)}.`;
    }
    const titleWord = rank === 0 ? "country" : `${ordinal(rank)} administrative division`;
    if (same) detail += ` Same ${titleWord}.`;

    // Spatial area from the seekers' division polygon (skip country geometry, which is huge).
    let areaOps: AreaOp[] | undefined;
    if (rank > 0 && seekerVal) {
      try {
        const geoms = await fetchAdminGeometries([seekerVal], { lat: (bounds.south + bounds.north) / 2, lng: (bounds.west + bounds.east) / 2 });
        const rings = geoms[seekerVal.id] ?? [];
        if (rings.length) areaOps = [{ kind: "polygons", polygons: boundaryToPolygons(rings), keepInside: same }];
      } catch {
        // Highlight is best-effort; station elimination still works.
      }
    }

    return {
      answer: same ? "yes" : "no",
      label: same ? "Yes" : "No",
      detail,
      negative: !same,
      keep: (_lat, _lng, index) => {
        // Stations whose hierarchy could not be resolved are never eliminated.
        if (index < 0 || index >= stationAdmins.length || stationAdmins[index] === null) return true;
        const key = adminAreaKey(stationVals[index]);
        return same ? key === seekerKey : key !== seekerKey;
      },
      areaOps,
    };
  }

  // ----- Station name length ------------------------------------------------
  if (pending.kind === "station-name-length") {
    if (!stations.length) return nullArea("No transit stations are loaded for this board.");
    const seekerStation = nearestStationByCoord(stations, at);
    const hiderStation = nearestStationByCoord(stations, hider);
    if (!seekerStation || !hiderStation) return nullArea("No transit stations are loaded for this board.");
    const targetLen = seekerStation.name.length;
    const same = hiderStation.name.length === targetLen;
    const keep = (lat: number, lng: number, index: number) => {
      const len =
        index >= 0 && index < stations.length ? stations[index].name.length : nearestStationByCoord(stations, { lat, lng })?.name.length ?? -1;
      return (len === targetLen) === same;
    };
    return {
      answer: same ? "yes" : "no",
      label: same ? "Yes" : "No",
      detail: `Station name length: seekers' nearest ${seekerStation.name} is ${targetLen} characters; hider's ${hiderStation.name} is ${hiderStation.name.length}.`,
      negative: !same,
      keep,
    };
  }

  // ----- Transit line -------------------------------------------------------
  if (pending.kind === "transit-line") {
    const lines = await fetchTransitLines(bounds);
    if (!lines.length) return nullArea("No transit line data was found near this board.");
    const near = nearestTransitLine(lines, at);
    if (near.index < 0) return nullArea("No transit line data was found near this board.");
    const line = lines[near.index];
    const stops = transitLineStopsAt(line, hider);
    const keep = (lat: number, lng: number) => transitLineStopsAt(line, { lat, lng }) === stops;
    // transitLineStopsAt measures to stop points when the route has them, else to its paths.
    const usesPoints = line.points.length > 0;
    return {
      answer: stops ? "yes" : "no",
      label: stops ? "Yes" : "No",
      detail: `Nearest transit line to the seekers: ${line.name}. It ${stops ? "stops" : "does not stop"} at the hider's station.`,
      negative: !stops,
      keep,
      areaOps: [
        {
          kind: "buffer",
          paths: usesPoints ? [] : line.paths,
          points: usesPoints ? line.points : [],
          radiusM: 220,
          keepInside: stops,
        },
      ],
    };
  }

  // ----- Landmass -----------------------------------------------------------
  if (pending.kind === "landmass") {
    const landmasses = await fetchLandmasses(bounds);
    const hiderLm = landmassAt(landmasses, hider);
    const seekerLm = landmassAt(landmasses, at);
    const seekerId = seekerLm?.id ?? "mainland";
    const same = (hiderLm?.id ?? "mainland") === seekerId;
    const keep = (lat: number, lng: number) => ((landmassAt(landmasses, { lat, lng })?.id ?? "mainland") === seekerId) === same;
    const hiderName = hiderLm?.name ?? "the mainland";
    const seekerName = seekerLm?.name ?? "the mainland";
    // Islands are the mapped landmass polygons; every point outside them is the mainland.
    let areaOps: AreaOp[] | undefined;
    if (landmasses.length) {
      if (seekerLm) {
        // Seeker on an island: matching region = that island; non-matching = outside it.
        areaOps = [{ kind: "polygons", polygons: boundaryToPolygons(seekerLm.rings), keepInside: same }];
      } else {
        // Seeker on the mainland: mainland = outside all islands; any island = inside any island.
        const islands = landmasses.flatMap((lm) => boundaryToPolygons(lm.rings));
        if (islands.length) areaOps = [{ kind: "polygons", polygons: islands, keepInside: !same }];
      }
    }
    return {
      answer: same ? "yes" : "no",
      label: same ? "Yes" : "No",
      detail: same ? `Both on ${hiderName}.` : `Hider: ${hiderName} · Seekers: ${seekerName}.`,
      negative: !same,
      keep,
      areaOps,
    };
  }

  // ----- Major body of water (matching) --------------------------------------
  if (pending.kind === "water-match") {
    const waters = await fetchWaterBodies(bounds, true);
    if (!waters.length) return nullArea("No named major bodies of water were found near this board — that's a null answer.");
    const nearS = nearestWaterBody(waters, at);
    const nearH = nearestWaterBody(waters, hider);
    const same = nearS.index === nearH.index;
    const fS = waters[nearS.index];
    const fH = waters[nearH.index];
    const keep = (lat: number, lng: number) => (nearestWaterBody(waters, { lat, lng }).index === nearS.index) === same;
    return {
      answer: same ? "yes" : "no",
      label: same ? "Yes" : "No",
      detail: same
        ? `Both are nearest to ${fS.name} (${formatDistanceMeters(nearH.distanceM, units)} from the hider).`
        : `Seekers: ${fS.name} (${formatDistanceMeters(nearS.distanceM, units)}) · Hider: ${fH.name} (${formatDistanceMeters(nearH.distanceM, units)}).`,
      negative: !same,
      keep,
    };
  }

  // ----- Body of water (measuring) -------------------------------------------
  if (pending.kind === "water-measure") {
    const waters = await fetchWaterBodies(bounds, false);
    if (!waters.length) return nullArea("No named bodies of water were found near this board — that's a null answer.");
    const dS = nearestWaterBody(waters, at).distanceM;
    const dH = nearestWaterBody(waters, hider).distanceM;
    const closer = dH <= dS + 0.5;
    const keep = (lat: number, lng: number) => {
      const d = nearestWaterBody(waters, { lat, lng }).distanceM;
      return closer ? d <= dS + 1 : d > dS + 1;
    };
    // Points within dS+1 of any water shoreline/line/point are "closer".
    const areaOps: AreaOp[] | undefined = Number.isFinite(dS)
      ? [
          {
            kind: "buffer",
            paths: waters.flatMap((w) => w.paths),
            points: waters.flatMap((w) => w.points),
            radiusM: dS + 1,
            keepInside: closer,
          },
        ]
      : undefined;
    return {
      answer: closer ? "closer" : "further",
      label: closer ? "Closer" : "Further",
      detail: `Nearest named body of water: seekers ${formatDistanceMeters(dS, units)}, hider ${formatDistanceMeters(dH, units)}.`,
      negative: !closer,
      keep,
      areaOps,
    };
  }

  // ----- Sea level (measuring) -----------------------------------------------
  if (pending.kind === "elevation-measure") {
    const stationPoints = stations.map((s) => ({ lat: s.lat, lng: s.lng }));
    const elevations = await fetchElevations([...stationPoints, hider, at]);
    const seekerElev = elevations[elevations.length - 1];
    const hiderElev = elevations[elevations.length - 2];
    const closer = Math.abs(hiderElev) <= Math.abs(seekerElev) + 0.5;
    const keep = (_lat: number, _lng: number, index: number) => {
      if (index < 0 || index >= stations.length) return true;
      const elev = elevations[index];
      return Number.isFinite(elev) && (closer ? Math.abs(elev) <= Math.abs(seekerElev) + 1 : Math.abs(elev) > Math.abs(seekerElev) + 1);
    };
    return {
      answer: closer ? "closer" : "further",
      label: closer ? "Closer" : "Further",
      detail: `Elevation above sea level: seekers ${Math.round(seekerElev)} m, hider ${Math.round(hiderElev)} m.`,
      negative: !closer,
      keep,
    };
  }

  // ----- Admin division border (measuring) ------------------------------------
  if (pending.kind === "admin-border") {
    const rank = p.adminRank ?? 1;
    const [stationAdmins, seekerAdmins] = await Promise.all([fetchStationAdmins(stations, bounds), fetchPointAdmins(at)]);
    const areaMap = new Map<string, AdminArea>();
    const addArea = (hierarchy: AdminArea[] | null) => {
      const area = hierarchy ? adminDivisionFor(hierarchy, rank) : null;
      if (area) areaMap.set(adminAreaKey(area), area);
    };
    stationAdmins.forEach(addArea);
    addArea(seekerAdmins);
    const areas = [...areaMap.values()];
    if (!areas.length) return nullArea(`No ${ordinal(rank)} admin division boundaries are mapped near this board.`);
    const center = { lat: (bounds.south + bounds.north) / 2, lng: (bounds.west + bounds.east) / 2 };
    const geoms = await fetchAdminGeometries(areas, center);
    const paths: LatLng[][] = [];
    for (const area of areas) {
      for (const ring of geoms[area.id] ?? []) {
        paths.push(ring.outer);
        for (const hole of ring.holes) paths.push(hole);
      }
    }
    if (!paths.length) return nullArea(`No ${ordinal(rank)} admin division boundaries are mapped near this board.`);
    const dS = distanceToPathsMeters(at, paths);
    const dH = distanceToPathsMeters(hider, paths);
    if (!Number.isFinite(dS) || !Number.isFinite(dH)) return nullArea(`No ${ordinal(rank)} admin division boundaries are mapped near this board.`);
    const closer = dH <= dS + 0.5;
    const keep = (lat: number, lng: number) => {
      const d = distanceToPathsMeters({ lat, lng }, paths);
      return closer ? d <= dS + 1 : d > dS + 1;
    };
    return {
      answer: closer ? "closer" : "further",
      label: closer ? "Closer" : "Further",
      detail: `Nearest ${ordinal(rank)} admin division border: seekers ${formatDistanceMeters(dS, units)}, hider ${formatDistanceMeters(dH, units)}.`,
      negative: !closer,
      keep,
      areaOps: [{ kind: "buffer", paths, points: [], radiusM: dS + 1, keepInside: closer }],
    };
  }

  // ----- Metro lines (tentacle) ------------------------------------------------
  if (pending.kind === "metro-tentacle") {
    const R = p.radiusM ?? 0;
    const dHS = haversineMeters(hider, at);
    if (dHS > R + 0.01) {
      const keep = (lat: number, lng: number) => haversineMeters({ lat, lng }, at) > R + 0.01;
      return {
        answer: "outside",
        label: "Not within reach",
        detail: `Hider is ${formatDistanceMeters(dHS, units)} from the seekers — outside the ${p.radiusLabel} reach of metro lines.`,
        negative: false,
        keep,
        areaOps: [{ kind: "radar", center: { ...at }, radiusM: R, keepInside: false }],
      };
    }
    const allLines = await fetchTransitLines(bounds);
    const metro = allLines.filter((l) => l.kind === "subway");
    const candidates = metro.filter((l) => distanceToPathsMeters(at, l.paths, l.points) <= R + 0.01);
    if (!candidates.length) {
      return {
        answer: "null",
        label: "Null",
        detail: `Hider is within reach, but there are no metro lines within ${p.radiusLabel} of the seekers — null answer.`,
        negative: false,
        keep: (lat, lng) => haversineMeters({ lat, lng }, at) <= R + 0.01,
      };
    }
    const targetIdx = nearestTransitLine(candidates, hider).index;
    const target = candidates[targetIdx];
    const dHT = distanceToPathsMeters(hider, target.paths, target.points);
    const keep = (lat: number, lng: number) =>
      haversineMeters({ lat, lng }, at) <= R + 0.01 && nearestTransitLine(candidates, { lat, lng }).index === targetIdx;
    return {
      answer: "named",
      label: target.name,
      detail: `Hider is within ${p.radiusLabel} of the seekers and nearest to ${target.name} (${formatDistanceMeters(dHT, units)}). ${candidates.length} metro line${candidates.length === 1 ? "" : "s"} within reach.`,
      negative: false,
      keep,
    };
  }

  // ----- Matching a nearest POI ---------------------------------------------
  if (pending.kind === "poi-match") {
    const poiKey = p.poiKey!;
    const meta = POI_META[poiKey];
    const res = await fetchPois(poiKey, bounds, false, { points: [at] });
    const features = res.features;
    if (!features.length) {
      return nullComput(poiKey, keepAll, `No ${meta.plural} were found anywhere on the board — this is a null answer. Null answers still earn cards.`);
    }
    const nearS = nearestPoiToPoint(features, at);
    const nearH = nearestPoiToPoint(features, hider);
    const same = nearS.index === nearH.index;
    const fS = features[nearS.index];
    const fH = features[nearH.index];
    const keep = (lat: number, lng: number) => (nearestAmong(features, { lat, lng }) === nearS.index) === same;
    // Exact Voronoi cell of the seekers' nearest POI (a convex polygon clipped to the board).
    const cell = voronoiCellPolygon(
      { lat: fS.lat, lng: fS.lng },
      features.filter((_f, i) => i !== nearS.index),
      bounds,
    );
    return {
      answer: same ? "yes" : "no",
      label: same ? "Yes" : "No",
      detail: same
        ? `Both are nearest to ${fS.name} (${formatDistanceMeters(nearH.distanceM, units)} from the hider).`
        : `Seekers: ${fS.name} (${formatDistanceMeters(nearS.distanceM, units)}) · Hider: ${fH.name} (${formatDistanceMeters(nearH.distanceM, units)}).`,
      negative: !same,
      keep,
      areaOps: cell.length >= 3 ? [{ kind: "polygons", polygons: [[cell]], keepInside: same }] : undefined,
      dataNote: res.truncated ? `OpenStreetMap returned the maximum number of ${meta.plural}; nearest results may be approximate.` : undefined,
    };
  }

  // ----- Measuring a POI -----------------------------------------------------
  if (pending.kind === "poi-measure") {
    const poiKey = p.poiKey!;
    const meta = POI_META[poiKey];
    const res = await fetchPois(poiKey, bounds, false, { points: [at] });
    const features = res.features;
    if (!features.length) {
      return nullComput(poiKey, keepAll, `No ${meta.plural} were found anywhere on the board — this is a null answer. Null answers still earn cards.`);
    }
    const dS = nearestPoiToPoint(features, at).distanceM;
    const dH = nearestPoiToPoint(features, hider).distanceM;
    const closer = dH <= dS;
    const keep = (lat: number, lng: number) => {
      const d = nearestPoiToPoint(features, { lat, lng }).distanceM;
      return closer ? d <= dS + 0.05 : d > dS + 0.05;
    };
    return {
      answer: closer ? "closer" : "further",
      label: closer ? "Closer" : "Further",
      detail: `Nearest ${meta.label.toLowerCase()}: seekers ${formatDistanceMeters(dS, units)}, hider ${formatDistanceMeters(dH, units)}.`,
      negative: !closer,
      keep,
      areaOps: [
        {
          kind: "buffer",
          paths: [],
          points: features.map((f) => ({ lat: f.lat, lng: f.lng })),
          radiusM: Number.isFinite(dS) ? dS + 0.05 : 0,
          keepInside: closer,
        },
      ],
      dataNote: res.truncated ? `OpenStreetMap returned the maximum number of ${meta.plural}; nearest results may be approximate.` : undefined,
    };
  }

  // ----- Tentacles ------------------------------------------------------------
  if (pending.kind === "tentacle") {
    const poiKey = p.poiKey!;
    const meta = POI_META[poiKey];
    const R = p.radiusM ?? 0;
    const res = await fetchPois(poiKey, bounds, false, { reach: { center: at, radiusM: R } });
    const features = res.features;
    const dHS = haversineMeters(hider, at);
    if (dHS > R + 0.01) {
      const keep = (lat: number, lng: number) => haversineMeters({ lat, lng }, at) > R + 0.01;
      return {
        answer: "outside",
        label: "Not within reach",
        detail: `Hider is ${formatDistanceMeters(dHS, units)} from the seekers — outside the ${p.radiusLabel} reach of ${meta.plural}.`,
        negative: false,
        keep,
        areaOps: [{ kind: "radar", center: { ...at }, radiusM: R, keepInside: false }],
        dataNote: res.truncated ? `OpenStreetMap returned the maximum number of ${meta.plural}.` : undefined,
      };
    }
    const candidates = features.filter((f) => haversineMeters(f, at) <= R + 0.01);
    if (!candidates.length) {
      return nullComput(
        poiKey,
        (lat, lng) => haversineMeters({ lat, lng }, at) <= R + 0.01,
        `Hider is within reach, but there are no ${meta.plural} within ${p.radiusLabel} of the seekers — null answer.`,
      );
    }
    const targetIdx = nearestAmong(candidates, hider);
    const target = candidates[targetIdx];
    const dHT = haversineMeters(hider, target);
    const keep = (lat: number, lng: number) => haversineMeters({ lat, lng }, at) <= R + 0.01 && nearestAmong(candidates, { lat, lng }) === targetIdx;
    // Within reach of the seekers AND in the target POI's Voronoi cell among reachable candidates.
    const cell = voronoiCellPolygon(
      { lat: target.lat, lng: target.lng },
      candidates.filter((_f, i) => i !== targetIdx),
      bounds,
    );
    const areaOps: AreaOp[] = [{ kind: "radar", center: { ...at }, radiusM: R + 0.01, keepInside: true }];
    if (cell.length >= 3) areaOps.push({ kind: "polygons", polygons: [[cell]], keepInside: true });
    return {
      answer: "named",
      label: target.name,
      detail: `Hider is within ${p.radiusLabel} of the seekers and nearest to ${target.name} (${formatDistanceMeters(dHT, units)}). ${candidates.length} ${candidates.length === 1 ? "candidate" : "candidates"} in reach.`,
      negative: false,
      keep,
      areaOps,
      dataNote: res.truncated ? `OpenStreetMap returned the maximum number of ${meta.plural}; nearest results may be approximate.` : undefined,
    };
  }

  // ----- Weather --------------------------------------------------------------
  if (pending.kind === "weather") {
    const metric = p.weatherKey!;
    const table = await getWeatherTable(bounds);
    const vH = sampleWeather(table, hider.lat, hider.lng, metric);
    const vS = sampleWeather(table, at.lat, at.lng, metric);
    if (!Number.isFinite(vH) || !Number.isFinite(vS)) {
      throw new Error("Live weather data is unavailable for this area right now.");
    }
    const tol = metric === "temperature" ? 0.05 : metric === "wind" ? 0.2 : metric === "air" ? 1 : 0.5;
    const diff = vH - vS;
    const answer = diff > tol ? "higher" : diff < -tol ? "lower" : "equal";
    const label = answer === "higher" ? "Higher" : answer === "lower" ? "Lower" : "Equal";
    const fmt = (v: number) => weatherValueLabel(metric, v, units);
    const keep = (lat: number, lng: number) => {
      if (answer === "equal") return true;
      const v = sampleWeather(table, lat, lng, metric);
      if (!Number.isFinite(v)) return false;
      const d = v - vS;
      return answer === "higher" ? d > tol : d < -tol;
    };
    const loops = answer === "equal" ? [] : weatherRegionLoops(table, metric, answer === "higher" ? vS + tol : vS - tol, answer === "higher");
    return {
      answer,
      label,
      detail: `Hider: ${fmt(vH)} · Seekers: ${fmt(vS)}. Live Open-Meteo reading, interpolated across the board.`,
      negative: false,
      keep,
      areaOps: loops.some((l) => l.length >= 3) ? [{ kind: "polygons", polygons: [loops], keepInside: true }] : undefined,
    };
  }

  throw new Error("Unsupported question kind.");
}

export function rewardFor(pending: PendingQuestion, mode: Mode, answer: AnswerComputation): { draw: number; keep: number } {
  return computeBaseReward(mode, pending.category, answer.negative, answer.rewardOverride);
}
