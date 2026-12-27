import type { AdminArea, AreaOp, Bounds, LatLng, PendingQuestion, PreviewArea, TransitStation } from "../types";
import { POI_META } from "../data/questions";
import {
  adminDivisionFor,
  fetchAdminGeometries,
  fetchPointAdmins,
  fetchPois,
  fetchStationAdmins,
  getWeatherTable,
  nearestPoiToPoint,
  sampleWeather,
} from "./external";
import {
  distanceToPathsMeters,
  fetchLandmasses,
  fetchTransitLines,
  fetchWaterBodies,
  landmassAt,
  nearestWaterBody,
} from "./geoFeatures";
import { boundsCenter, haversineMeters, voronoiCellPolygon } from "./geo";
import { boundaryToPolygons, weatherContourLoops, weatherTolerance } from "./solver";

const COLOR_POSITIVE = "#2f9e44";
const COLOR_NEGATIVE = "#e8590c";
const COLOR_NEUTRAL = "#64748b";

export interface PreviewAreaContext {
  bounds: Bounds;
  seeker: LatLng;
  stations: TransitStation[];
}

function pair(positiveLabel: string, negativeLabel: string, positiveOps: AreaOp[], negativeOps: AreaOp[]): PreviewArea[] {
  const out: PreviewArea[] = [];
  if (positiveOps.length) out.push({ option: positiveLabel, color: COLOR_POSITIVE, ops: positiveOps });
  if (negativeOps.length) out.push({ option: negativeLabel, color: COLOR_NEGATIVE, ops: negativeOps });
  return out;
}

/**
 * Compute colored map regions showing where each possible answer option would be true
 * for the seekers' current spot. Mirrors the same geometry rules used by the solver.
 */
export async function computePreviewAreas(pending: PendingQuestion, ctx: PreviewAreaContext): Promise<PreviewArea[]> {
  const { bounds, stations } = ctx;
  const at = pending.at;
  const p = pending.params;

  switch (pending.kind) {
    case "radar": {
      const R = p.radiusM ?? 0;
      if (!(R > 0)) return [];
      return pair(
        "Yes",
        "No",
        [{ kind: "radar", center: { ...at }, radiusM: R, keepInside: true }],
        [{ kind: "radar", center: { ...at }, radiusM: R, keepInside: false }],
      );
    }

    case "thermometer": {
      const from = pending.from ?? pending.at;
      if (Math.abs(from.lat - at.lat) < 1e-12 && Math.abs(from.lng - at.lng) < 1e-12) return [];
      return pair(
        "Hotter",
        "Colder",
        [{ kind: "thermometer", from: { ...from }, to: { ...at }, keepHotter: true }],
        [{ kind: "thermometer", from: { ...from }, to: { ...at }, keepHotter: false }],
      );
    }

    case "coord-match": {
      const axis = p.axis ?? "lat";
      const floor = Math.floor(at[axis]);
      return pair(
        "Yes",
        "No",
        [{ kind: "coord", axis, floor, same: true }],
        [{ kind: "coord", axis, floor, same: false }],
      );
    }

    case "admin-match": {
      const rank = p.adminRank ?? 0;
      if (rank <= 0) return [];
      const seekerAreas = await fetchPointAdmins(at);
      const seekerVal = adminDivisionFor(seekerAreas, rank);
      if (!seekerVal) return [];
      const geoms = await fetchAdminGeometries([seekerVal], boundsCenter(bounds));
      const rings = geoms[seekerVal.id] ?? [];
      if (!rings.length) return [];
      const polygons = boundaryToPolygons(rings);
      return pair(
        "Yes",
        "No",
        [{ kind: "polygons", polygons, keepInside: true }],
        [{ kind: "polygons", polygons, keepInside: false }],
      );
    }

    case "poi-match": {
      if (!p.poiKey) return [];
      const res = await fetchPois(p.poiKey, bounds, false, { points: [at] });
      if (!res.features.length) return [];
      const near = nearestPoiToPoint(res.features, at);
      const site = res.features[near.index];
      const cell = voronoiCellPolygon(
        { lat: site.lat, lng: site.lng },
        res.features.filter((_f, i) => i !== near.index),
        bounds,
      );
      if (cell.length < 3) return [];
      const polygons = [[cell]];
      return pair(
        "Yes · same",
        "No · different",
        [{ kind: "polygons", polygons, keepInside: true }],
        [{ kind: "polygons", polygons, keepInside: false }],
      );
    }

    case "poi-measure": {
      if (!p.poiKey) return [];
      const res = await fetchPois(p.poiKey, bounds, false, { points: [at] });
      if (!res.features.length) return [];
      const dS = nearestPoiToPoint(res.features, at).distanceM;
      if (!Number.isFinite(dS)) return [];
      const points = res.features.map((f) => ({ lat: f.lat, lng: f.lng }));
      return pair(
        "Closer",
        "Further",
        [{ kind: "buffer", paths: [], points, radiusM: dS + 0.05, keepInside: true }],
        [{ kind: "buffer", paths: [], points, radiusM: dS + 0.05, keepInside: false }],
      );
    }

    case "weather": {
      const metric = p.weatherKey;
      if (!metric) return [];
      const table = await getWeatherTable(bounds);
      const vS = sampleWeather(table, at.lat, at.lng, metric);
      if (!Number.isFinite(vS)) return [];
      const tol = weatherTolerance(metric);
      const out: PreviewArea[] = [];
      const add = (option: string, color: string, insideValue: (v: number) => boolean) => {
        const loops = weatherContourLoops(table, metric, insideValue);
        if (loops.some((l) => l.length >= 3)) out.push({ option, color, ops: [{ kind: "polygons", polygons: [loops], keepInside: true }] });
      };
      add("Higher", COLOR_POSITIVE, (v) => v > vS + tol);
      add("Lower", COLOR_NEGATIVE, (v) => v < vS - tol);
      add("Equal", COLOR_NEUTRAL, (v) => Math.abs(v - vS) <= tol);
      return out;
    }

    case "landmass": {
      const landmasses = await fetchLandmasses(bounds);
      if (!landmasses.length) return [];
      const seekerLm = landmassAt(landmasses, at);
      if (seekerLm) {
        const polygons = boundaryToPolygons(seekerLm.rings);
        return pair(
          "Yes",
          "No",
          [{ kind: "polygons", polygons, keepInside: true }],
          [{ kind: "polygons", polygons, keepInside: false }],
        );
      }
      const islands = landmasses.flatMap((lm) => boundaryToPolygons(lm.rings));
      if (!islands.length) return [];
      return pair(
        "Yes",
        "No",
        [{ kind: "polygons", polygons: islands, keepInside: false }],
        [{ kind: "polygons", polygons: islands, keepInside: true }],
      );
    }

    case "water-measure": {
      const waters = await fetchWaterBodies(bounds, false);
      if (!waters.length) return [];
      const dS = nearestWaterBody(waters, at).distanceM;
      if (!Number.isFinite(dS)) return [];
      const paths = waters.flatMap((w) => w.paths);
      const points = waters.flatMap((w) => w.points);
      return pair(
        "Closer",
        "Further",
        [{ kind: "buffer", paths, points, radiusM: dS + 1, keepInside: true }],
        [{ kind: "buffer", paths, points, radiusM: dS + 1, keepInside: false }],
      );
    }

    case "admin-border": {
      const rank = p.adminRank ?? 1;
      const [stationAdmins, seekerAdmins] = await Promise.all([fetchStationAdmins(stations, bounds), fetchPointAdmins(at)]);
      const areaMap = new Map<string, AdminArea>();
      const addArea = (hierarchy: AdminArea[] | null) => {
        const area = hierarchy ? adminDivisionFor(hierarchy, rank) : null;
        if (area) areaMap.set(`${area.level}|${area.name}`, area);
      };
      stationAdmins.forEach(addArea);
      addArea(seekerAdmins);
      const areas = [...areaMap.values()];
      if (!areas.length) return [];
      const geoms = await fetchAdminGeometries(areas, boundsCenter(bounds));
      const paths: LatLng[][] = [];
      for (const area of areas) {
        for (const ring of geoms[area.id] ?? []) {
          paths.push(ring.outer);
          for (const hole of ring.holes) paths.push(hole);
        }
      }
      if (!paths.length) return [];
      const dS = distanceToPathsMeters(at, paths);
      if (!Number.isFinite(dS)) return [];
      return pair(
        "Closer",
        "Further",
        [{ kind: "buffer", paths, points: [], radiusM: dS + 1, keepInside: true }],
        [{ kind: "buffer", paths, points: [], radiusM: dS + 1, keepInside: false }],
      );
    }

    case "tentacle": {
      const R = p.radiusM ?? 0;
      if (!(R > 0) || !p.poiKey) return [];
      const poi = POI_META[p.poiKey];
      const poiName = poi.label.toLowerCase();
      const res = await fetchPois(p.poiKey, bounds, false, { reach: { center: at, radiusM: R } });
      const candidates = res.features.filter((f) => haversineMeters(f, at) <= R + 0.01);
      const insideLabel = candidates.length ? `Named ${poiName}` : "Null";
      const insideColor = candidates.length ? COLOR_POSITIVE : COLOR_NEUTRAL;
      return [
        {
          option: insideLabel,
          color: insideColor,
          ops: [{ kind: "radar", center: { ...at }, radiusM: R + 0.01, keepInside: true }],
        },
        {
          option: "Outside reach",
          color: COLOR_NEGATIVE,
          ops: [{ kind: "radar", center: { ...at }, radiusM: R + 0.01, keepInside: false }],
        },
      ];
    }

    case "metro-tentacle": {
      const R = p.radiusM ?? 0;
      if (!(R > 0)) return [];
      const lines = await fetchTransitLines(bounds);
      const metro = lines.filter((l) => l.kind === "subway");
      const candidates = metro.filter((l) => distanceToPathsMeters(at, l.paths, l.points) <= R + 0.01);
      const insideLabel = candidates.length ? "Named line" : "Null";
      const insideColor = candidates.length ? COLOR_POSITIVE : COLOR_NEUTRAL;
      return [
        {
          option: insideLabel,
          color: insideColor,
          ops: [{ kind: "radar", center: { ...at }, radiusM: R + 0.01, keepInside: true }],
        },
        {
          option: "Outside reach",
          color: COLOR_NEGATIVE,
          ops: [{ kind: "radar", center: { ...at }, radiusM: R + 0.01, keepInside: false }],
        },
      ];
    }

    default:
      return [];
  }
}
