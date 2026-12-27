import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Crosshair, LocateFixed, Maximize2, Minus, Navigation, Plus, X } from "lucide-react";
import { AREA_GRID, useGame } from "../store";
import type { MapPreview } from "../store";
import { SIZE_META, decodeMask, formatCoord, formatDistanceMeters } from "../lib/geo";
import { nearestStation, stationEmoji } from "../lib/external";
import { buildImpossibleAreaRings, renderOrganicBoard, type Ring } from "../lib/organic";
import { ordinal } from "../data/questions";
import type { Mode } from "../types";

const ADMIN_COLORS = ["#ff7a2f", "#2f6bff", "#0f9d82", "#a44cff", "#d18b00", "#e6457a", "#0095c7", "#5f8f00", "#c45a12", "#5540c7", "#1a8a5e", "#b9366a"];
function adminColor(i: number): string {
  return ADMIN_COLORS[i % ADMIN_COLORS.length];
}
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

const SEEKER_ICON = L.divIcon({
  className: "leaflet-marker-clean",
  html: `<div class="seeker-marker"><span class="pulse"></span><span class="pulse p2"></span><span class="core"></span><span class="marker-label">SEEKERS</span></div>`,
  iconSize: [36, 36],
  iconAnchor: [18, 18],
});
const HIDER_ICON = L.divIcon({
  className: "leaflet-marker-clean",
  html: `<div class="hider-pin"><span class="hider-label">HIDER</span></div>`,
  iconSize: [44, 44],
  iconAnchor: [22, 40],
});
const ANCHOR_ICON = L.divIcon({
  className: "leaflet-marker-clean",
  html: `<div class="anchor-label">Last question</div><div class="anchor-dot"></div>`,
  iconSize: [12, 12],
  iconAnchor: [6, 6],
});

export default function MapView() {
  const board = useGame((s) => s.board)!;
  const config = useGame((s) => s.config)!;
  const role = useGame((s) => s.role);
  const phase = useGame((s) => s.phase);
  const seeker = useGame((s) => s.seeker);
  const hider = useGame((s) => s.hider);
  const pickMode = useGame((s) => s.pickMode);
  const mapPreview = useGame((s) => s.mapPreview);
  const setSeeker = useGame((s) => s.setSeeker);
  const setHider = useGame((s) => s.setHider);
  const setPickMode = useGame((s) => s.setPickMode);
  const pushToast = useGame((s) => s.pushToast);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const zoneGroupRef = useRef<L.LayerGroup | null>(null);
  const boardCircleRef = useRef<L.Circle | null>(null);
  const boardOutlineRef = useRef<L.Circle | null>(null);
  const boundaryGroupRef = useRef<L.LayerGroup | null>(null);
  const stationGroupRef = useRef<L.LayerGroup | null>(null);
  const lastHideoutFocusRef = useRef<string>("");
  const prevRoleRef = useRef(role);
  const boardPulseRef = useRef<HTMLDivElement | null>(null);
  const seekerRef = useRef<L.Marker | null>(null);
  const hiderRef = useRef<L.Marker | null>(null);
  const hiderZoneRef = useRef<L.Circle | null>(null);
  const previewGroupRef = useRef<L.LayerGroup | null>(null);
  const [locating, setLocating] = useState(false);
  const prevRemainingRef = useRef(board.remaining);

  const zoneRadiusM = SIZE_META[config.size].zoneRadiusM;
  const hasBoundary = !!config.boundary?.length;
  const overlay = useMemo(
    () =>
      renderOrganicBoard({
        stations: board.stations,
        alive: decodeMask(board.mask),
        center: config.center,
        radiusKm: hasBoundary ? undefined : config.radiusKm,
        boundary: config.boundary,
        bounds: board.bounds,
        zoneRadiusM,
        // Zones are drawn as Leaflet vector polygons in the game map so borders stay
        // razor-sharp at any zoom; only the ring geometry is needed here.
        noCanvas: true,
      }),
    [board.mask, board.stations, config.center.lat, config.center.lng, config.radiusKm, config.boundary, hasBoundary, board.bounds, zoneRadiusM],
  );
  const possibleArea = useMemo(() => {
    try {
      const bytes = board.areaMask ? decodeMask(board.areaMask) : new Uint8Array(AREA_GRID * AREA_GRID).fill(1);
      return bytes.length === AREA_GRID * AREA_GRID ? bytes : new Uint8Array(AREA_GRID * AREA_GRID).fill(1);
    } catch {
      return new Uint8Array(AREA_GRID * AREA_GRID).fill(1);
    }
  }, [board.areaMask]);
  const impossibleArea = useMemo(
    () =>
      buildImpossibleAreaRings({
        bounds: board.bounds,
        center: config.center,
        radiusKm: hasBoundary ? undefined : config.radiusKm,
        boundary: config.boundary,
        possibleArea,
        areaGrid: AREA_GRID,
        areaOps: board.areaOps,
      }),
    [board.bounds, config.center.lat, config.center.lng, config.radiusKm, config.boundary, hasBoundary, possibleArea, board.areaOps],
  );
  const remainingPct = board.total > 0 ? (board.remaining / board.total) * 100 : 0;
  const showHider = role === "hider" || phase === "ended";
  // Seekers play on the plain map (stations as dots, board outlined) without zone highlights
  // until the round ends. Hiders always see the organic zone overlay.
  const showStationAreas = role === "hider" || phase === "ended";
  const modeMeta: Record<Mode, string> = { standard: "STANDARD", expert: "EXPERT" };

  // Map init
  useEffect(() => {
    if (!hostRef.current || mapRef.current) return;
    const map = L.map(hostRef.current, {
      zoomControl: false,
      attributionControl: true,
      zoomSnap: 0.5,
      minZoom: 2,
      maxZoom: 19,
    }).setView([config.center.lat, config.center.lng], 12);
    map.createPane("zonePane");
    map.getPane("zonePane")!.style.zIndex = "410";
    map.createPane("adminPane");
    map.getPane("adminPane")!.style.zIndex = "420";
    map.createPane("boardPane");
    map.getPane("boardPane")!.style.zIndex = "435";
    map.createPane("stationPane");
    map.getPane("stationPane")!.style.zIndex = "440";
    map.createPane("previewPane");
    map.getPane("previewPane")!.style.zIndex = "450";
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      subdomains: "abc",
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
    zoneGroupRef.current = L.layerGroup().addTo(map);
    stationGroupRef.current = L.layerGroup().addTo(map);
    previewGroupRef.current = L.layerGroup().addTo(map);

    map.on("click", (e: L.LeafletMouseEvent) => {
      const st = useGame.getState();
      const p = { lat: e.latlng.lat, lng: e.latlng.lng };
      if (st.pickMode === "seeker") {
        st.setSeeker(p);
        st.setPickMode(null);
      } else if (st.pickMode === "hider") {
        const ok = st.setHider(p);
        if (ok) st.setPickMode(null);
      }
    });

    mapRef.current = map;
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(hostRef.current);
    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      zoneGroupRef.current = null;
      boardCircleRef.current = null;
      boardOutlineRef.current = null;
      boundaryGroupRef.current = null;
      stationGroupRef.current = null;
      seekerRef.current = null;
      hiderRef.current = null;
      hiderZoneRef.current = null;
      previewGroupRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fitBoard = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    map.fitBounds(
      [
        [board.bounds.south, board.bounds.west],
        [board.bounds.north, board.bounds.east],
      ],
      { padding: [44, 44], animate: true },
    );
  }, [board.bounds]);

  useEffect(() => {
    fitBoard();
  }, [fitBoard]);

  // Board outline (circle or city/region boundary polygons)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!boundaryGroupRef.current) boundaryGroupRef.current = L.layerGroup().addTo(map);
    const group = boundaryGroupRef.current;
    group.clearLayers();
    if (!hasBoundary) return;
    for (const ring of config.boundary ?? []) {
      const latlngs = [ring.outer, ...ring.holes].map((r) => r.map((p) => [p.lat, p.lng] as [number, number]));
      L.polygon(latlngs, {
        pane: "boardPane",
        color: "#121826",
        weight: 2,
        dashArray: "7 7",
        fillColor: "#c8f05a",
        fillOpacity: 0.05,
        interactive: false,
      }).addTo(group);
    }
  }, [config.boundary, hasBoundary]);

  // Circular board: dark fill (hider view) below zones + crisp outline above zones.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!hasBoundary) {
      const center: [number, number] = [config.center.lat, config.center.lng];
      const radius = config.radiusKm * 1000;
      if (!boardCircleRef.current) {
        boardCircleRef.current = L.circle(center, {
          pane: "overlayPane",
          radius,
          stroke: false,
          fill: false,
          interactive: false,
        }).addTo(map);
      } else {
        boardCircleRef.current.setLatLng(center);
        boardCircleRef.current.setRadius(radius);
      }
      if (!boardOutlineRef.current) {
        boardOutlineRef.current = L.circle(center, {
          pane: "boardPane",
          radius,
          color: "#121826",
          weight: 2.2,
          fill: false,
          interactive: false,
        }).addTo(map);
      } else {
        boardOutlineRef.current.setLatLng(center);
        boardOutlineRef.current.setRadius(radius);
      }
    } else {
      if (boardCircleRef.current) {
        boardCircleRef.current.remove();
        boardCircleRef.current = null;
      }
      if (boardOutlineRef.current) {
        boardOutlineRef.current.remove();
        boardOutlineRef.current = null;
      }
    }
  }, [config.center.lat, config.center.lng, config.radiusKm, hasBoundary, showStationAreas]);

  // Area + zone overlays as vector polygons, razor-sharp at every zoom level.
  useEffect(() => {
    const group = zoneGroupRef.current;
    if (!group) return;
    group.clearLayers();
    const { south, west, north, east } = board.bounds;
    const toLatLngs = (rings: Ring[], U: number) =>
      rings.map((ring) => ring.map(([x, y]) => [north - (y / U) * (north - south), west + (x / U) * (east - west)] as [number, number]));

    // Grey out the board area ruled out by the answers. This is independent of station
    // hiding-zone circles: impossible stations do not have their zones shaded/cut.
    if (impossibleArea.rings.length) {
      L.polygon(toLatLngs(impossibleArea.rings, impossibleArea.grid), {
        pane: "zonePane",
        interactive: false,
        className: "zone-impossible",
        color: "#4b5563",
        weight: 1.5,
        opacity: 0.7,
        fillColor: "#6b7280",
        fillOpacity: 0.36,
        fillRule: "evenodd",
      }).addTo(group);
    }

    // Possible station zones stay hidden for seekers until endgame; hiders see them.
    if (showStationAreas && overlay.rings.length) {
      L.polygon(toLatLngs(overlay.rings, overlay.grid), {
        pane: "zonePane",
        interactive: false,
        color: "#121826",
        weight: 2.8,
        opacity: 0.95,
        fillColor: "#c8f05a",
        fillOpacity: 0.66,
        fillRule: "evenodd",
      }).addTo(group);
    }
  }, [overlay.rings, overlay.grid, impossibleArea, showStationAreas, board.bounds]);

  // Hider mode frames the hideout's hiding zone as the default view. The user can
  // still pan/zoom freely; we only refit when entering hider mode or changing hideout.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (phase === "moving" || phase === "ended") {
      lastHideoutFocusRef.current = "";
      prevRoleRef.current = role;
      fitBoard();
      return;
    }
    if (role !== "hider") {
      if (prevRoleRef.current === "hider") fitBoard();
      lastHideoutFocusRef.current = "";
      prevRoleRef.current = role;
      return;
    }
    prevRoleRef.current = role;
    const key = `${hider.lat.toFixed(6)},${hider.lng.toFixed(6)}:${zoneRadiusM}`;
    if (lastHideoutFocusRef.current === key) return;
    lastHideoutFocusRef.current = key;
    map.fitBounds(L.latLng(hider.lat, hider.lng).toBounds(zoneRadiusM * 2), { padding: [12, 12], animate: true });
  }, [role, phase, hider.lat, hider.lng, zoneRadiusM, fitBoard]);

  // Pulse the progress bar whenever stations are eliminated
  useEffect(() => {
    if (board.remaining < prevRemainingRef.current) {
      const el = boardPulseRef.current;
      if (el) {
        el.classList.remove("chop-flash");
        void el.offsetWidth;
        el.classList.add("chop-flash");
      }
    }
    prevRemainingRef.current = board.remaining;
  }, [board.remaining]);

  // Seeker marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!seekerRef.current) {
      const m = L.marker([seeker.lat, seeker.lng], { icon: SEEKER_ICON, draggable: true, zIndexOffset: 1000 }).addTo(map);
      m.on("dragend", () => {
        const ll = m.getLatLng();
        useGame.getState().setSeeker({ lat: ll.lat, lng: ll.lng });
      });
      seekerRef.current = m;
    } else {
      seekerRef.current.setLatLng([seeker.lat, seeker.lng]);
    }
  }, [seeker.lat, seeker.lng]);

  // Station dots stay on the map; cut station zones appear dimmed instead of the station vanishing.
  useEffect(() => {
    const group = stationGroupRef.current;
    if (!group) return;
    group.clearLayers();
    const mask = decodeMask(board.mask);
    board.stations.forEach((st, i) => {
      if (mask[i] !== 1) {
        L.circleMarker([st.lat, st.lng], {
          pane: "stationPane",
          radius: 3,
          color: "#121826",
          weight: 1,
          opacity: 0.4,
          fillColor: "#fffdf8",
          fillOpacity: 0.45,
          interactive: false,
        }).addTo(group);
        return;
      }
      const marker = L.circleMarker([st.lat, st.lng], {
        pane: "stationPane",
        radius: 4.3,
        color: "#121826",
        weight: 1.4,
        fillColor: "#ffd05a",
        fillOpacity: 1,
      });
      marker.bindTooltip(`${stationEmoji(st.kind)} ${st.name}`, { direction: "top", offset: [0, -5], className: "poi-tooltip", opacity: 1 });
      marker.on("click", (ev: L.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(ev);
        const stState = useGame.getState();
        if (stState.role === "hider" && stState.phase !== "ended") {
          stState.setHider({ lat: st.lat, lng: st.lng });
          stState.setPickMode(null);
        }
      });
      marker.addTo(group);
    });
  }, [board.mask, board.stations]);

  // Hider marker + hideout zone
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (showHider) {
      if (!hiderRef.current) {
        const m = L.marker([hider.lat, hider.lng], {
          icon: HIDER_ICON,
          draggable: role === "hider" && phase !== "ended",
          zIndexOffset: 1100,
        }).addTo(map);
        m.on("dragend", () => {
          const ll = m.getLatLng();
          const ok = useGame.getState().setHider({ lat: ll.lat, lng: ll.lng });
          if (!ok) {
            const cur = useGame.getState().hider;
            m.setLatLng([cur.lat, cur.lng]);
          }
        });
        hiderRef.current = m;
      } else {
        hiderRef.current.setLatLng([hider.lat, hider.lng]);
        if (hiderRef.current.dragging) {
          if (role === "hider" && phase !== "ended") hiderRef.current.dragging.enable();
          else hiderRef.current.dragging.disable();
        }
      }
      if (!hiderZoneRef.current) {
        hiderZoneRef.current = L.circle([hider.lat, hider.lng], {
          pane: "previewPane",
          radius: zoneRadiusM,
          color: "#ff5d3a",
          weight: 2.4,
          dashArray: "7 6",
          fillColor: "#ff5d3a",
          fillOpacity: 0.08,
          interactive: false,
        }).addTo(map);
      } else {
        hiderZoneRef.current.setLatLng([hider.lat, hider.lng]);
        hiderZoneRef.current.setRadius(zoneRadiusM);
      }
    } else {
      if (hiderRef.current) {
        hiderRef.current.remove();
        hiderRef.current = null;
      }
      if (hiderZoneRef.current) {
        hiderZoneRef.current.remove();
        hiderZoneRef.current = null;
      }
    }
  }, [showHider, hider.lat, hider.lng, role, phase, zoneRadiusM]);

  // Map preview layers (radar circle / thermometer line / POI dots)
  useEffect(() => {
    const group = previewGroupRef.current;
    const map = mapRef.current;
    if (!group || !map) return;
    group.clearLayers();
    if (!mapPreview) return;
    drawPreview(group, mapPreview);
  }, [mapPreview, seeker]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    el.classList.toggle("map-picking", !!pickMode);
    return () => el.classList.remove("map-picking");
  }, [pickMode]);

  const useMyLocation = () => {
    if (!navigator.geolocation) {
      pushToast("error", "Location unavailable", "Geolocation isn't available in this browser. Drag the marker or click the map instead.");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        const st = useGame.getState();
        if (st.role === "seeker") {
          st.setSeeker(p);
          st.pushToast("success", "Seekers moved to your location", formatCoord(p));
        } else {
          const before = st.hider;
          const ok = st.setHider(p);
          if (ok) {
            const cur = useGame.getState();
            const aliveStations = cur.board ? cur.board.stations.filter((_s, i) => decodeMask(cur.board!.mask)[i] === 1) : [];
            const pool = cur.phase === "moving" && aliveStations.length > 1 ? cur.board!.stations.filter((st) => st.id !== cur.moveFromStationId) : aliveStations;
            const chosen = nearestStation(pool, p);
            if (phase === "moving") st.pushToast("success", "New hideout station chosen", chosen ? chosen.name : formatCoord(cur.hider));
            else if (before.lat === cur.hider.lat && before.lng === cur.hider.lng) st.pushToast("info", "Same station", "You're already at the nearest possible station.");
            else st.pushToast("success", "Hideout set to nearest station", chosen ? chosen.name : formatCoord(cur.hider));
          }
        }
      },
      (err) => {
        setLocating(false);
        pushToast(
          "error",
          "Couldn't get your location",
          err.code === 1
            ? "Location permission was denied. Click a station dot, drag the pin or use “Pick on map”."
            : "No location fix. Click a station dot, drag the pin or use “Pick on map”.",
        );
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 15000 },
    );
  };

  const pickLabel = role === "seeker" ? "Move seekers on map" : phase === "moving" ? "Pick a different station on map" : "Move hideout to nearest station";

  return (
    <div className="map-wrap">
      <div ref={hostRef} className="leaflet-host game-map" aria-label="Live game board map" />

      {/* Board stats card */}
      <div className="map-stats glass">
        <div className="map-stats-top">
          <span className="map-stats-kicker">Open station zones</span>
          <span className={`mini-badge ${config.mode}`}>{modeMeta[config.mode]}</span>
        </div>
        <div className="map-stats-main">
          <strong>{remainingPct.toFixed(remainingPct < 10 ? 1 : 0)}%</strong>
          <span>
            {board.remaining} of {board.total} station zone{board.total === 1 ? "" : "s"} still open
          </span>
        </div>
        <div className="map-progress">
          <div ref={boardPulseRef} className="map-progress-fill" style={{ width: `${Math.max(1.5, remainingPct)}%` }} />
        </div>
        <div className="map-stats-foot">
          <span>
            {config.center.label.split(",")[0]} ·{" "}
            {hasBoundary && config.boundaryAreaSqMi ? `${Math.round(config.boundaryAreaSqMi).toLocaleString()} sq mi` : `${formatDistanceMeters(config.radiusKm * 2000, config.units, 0)} across`}
            {showStationAreas ? ` · zones cover ${Math.round(overlay.coveragePct)}% of the board` : ""}
          </span>
          {showHider && <span className="hider-view-tag">HIDER VIEW · secret shown</span>}
        </div>
      </div>

      {pickMode && (
        <div className="map-pick-banner">
          <Crosshair size={16} />
          <span>
            {pickMode === "seeker"
              ? "Click the map to place the seekers"
              : phase === "moving"
                ? "Click a different transit station"
                : "Click the map — hideout snaps to a possible station"}
          </span>
          <button type="button" onClick={() => setPickMode(null)} aria-label="Cancel placement">
            <X size={15} />
          </button>
        </div>
      )}

      {/* Legend */}
      <div className="map-legend glass">
        {showStationAreas && (
          <span>
            <i className="legend-blob alive" /> Possible zones
          </span>
        )}
        <span>
          <i className="legend-blob impossible" /> Impossible area
        </span>
        <span>
          <i className="legend-dot station" /> Station
        </span>
        {mapPreview?.kind === "poi" && (
          <span>
            <i className="legend-dot poi" /> POI
          </span>
        )}
        {mapPreview?.kind === "admin" && (mapPreview.divisions?.length ?? 0) > 0 && (
          <>
            <span className="admin-legend-head">
              {ordinal(mapPreview.adminRank ?? 1)} divisions
            </span>
            {mapPreview.divisions!.map((d, i) => (
              <span key={d.id} className={`admin-legend-item ${d.isSeeker ? "seeker" : ""}`}>
                <i className="admin-swatch" style={{ background: adminColor(i) }} />
                {d.name}
                {d.isSeeker ? " · yours" : ""}
              </span>
            ))}
          </>
        )}
      </div>

      {/* Map controls */}
      <div className="map-controls">
        <button type="button" className="icon-btn map" onClick={() => mapRef.current?.zoomIn(1)} aria-label="Zoom in" title="Zoom in">
          <Plus size={18} />
        </button>
        <button type="button" className="icon-btn map" onClick={() => mapRef.current?.zoomOut(1)} aria-label="Zoom out" title="Zoom out">
          <Minus size={18} />
        </button>
        <button type="button" className="icon-btn map" onClick={fitBoard} aria-label="Fit board" title="Fit the game board">
          <Maximize2 size={16} />
        </button>
        <button type="button" className="icon-btn map accent" onClick={useMyLocation} disabled={locating} aria-label="Use my location" title="Use my current location">
          {locating ? <LocateFixed size={17} className="spin" /> : <Navigation size={17} />}
        </button>
        <button
          type="button"
          className={`icon-btn map ${pickMode ? "active" : ""}`}
          onClick={() => setPickMode(pickMode ? null : role === "hider" ? "hider" : "seeker")}
          aria-label={pickLabel}
          title={pickLabel}
        >
          <Crosshair size={17} />
        </button>
      </div>
    </div>
  );
}

function drawPreview(group: L.LayerGroup, preview: MapPreview) {
  if (preview.kind === "radar" && preview.center && preview.radiusM) {
    L.circle([preview.center.lat, preview.center.lng], {
      pane: "previewPane",
      radius: preview.radiusM,
      color: "#ff5d3a",
      weight: 2.5,
      dashArray: "7 6",
      fillColor: "#ff5d3a",
      fillOpacity: 0.08,
      interactive: false,
    }).addTo(group);
  }
  if (preview.kind === "thermo" && preview.from && preview.to) {
    L.polyline(
      [
        [preview.from.lat, preview.from.lng],
        [preview.to.lat, preview.to.lng],
      ],
      { pane: "previewPane", color: "#121826", weight: 3, dashArray: "2 8", interactive: false },
    ).addTo(group);
    L.marker([preview.from.lat, preview.from.lng], { icon: ANCHOR_ICON, interactive: false, zIndexOffset: 950 }).addTo(group);
    L.circleMarker([preview.to.lat, preview.to.lng], {
      pane: "previewPane",
      radius: 5,
      color: "#121826",
      weight: 2,
      fillColor: "#ffd05a",
      fillOpacity: 1,
      interactive: false,
    }).addTo(group);
  }
  if (preview.kind === "poi" && preview.pois) {
    const list = preview.pois.slice(0, 600);
    for (const f of list) {
      const marker = L.circleMarker([f.lat, f.lng], {
        pane: "previewPane",
        radius: 4.5,
        color: "#121826",
        weight: 1.6,
        fillColor: "#ff5d3a", // coral POIs — never the same gold as possible transit stations
        fillOpacity: 1,
      });
      marker.bindTooltip(f.name, { direction: "top", offset: [0, -5], className: "poi-tooltip", opacity: 1 });
      marker.addTo(group);
    }
  }
  if (preview.kind === "admin" && preview.divisions) {
    preview.divisions.forEach((d, i) => {
      const color = adminColor(i);
      for (const ring of d.rings) {
        const latlngs = [ring.outer, ...ring.holes].map((r) => r.map((p) => [p.lat, p.lng] as [number, number]));
        L.polygon(latlngs, {
          pane: "adminPane",
          color,
          weight: d.isSeeker ? 3.2 : 2,
          opacity: 1,
          fillColor: color,
          fillOpacity: d.isSeeker ? 0.34 : 0.2,
          interactive: false,
          className: `admin-division${d.isSeeker ? " seeker" : ""}`,
        }).addTo(group);
      }
      if (d.labelAt) {
        L.marker([d.labelAt.lat, d.labelAt.lng], {
          pane: "adminPane",
          interactive: false,
          icon: L.divIcon({
            className: "admin-label-wrap",
            html: `<span class="admin-division-label${d.isSeeker ? " seeker" : ""}" style="--admin-color:${color}">${escapeHtml(d.name)}</span>`,
            iconSize: [0, 0],
          }),
        }).addTo(group);
      }
    });
  }
}


