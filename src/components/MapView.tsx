import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Crosshair, LocateFixed, Maximize2, Minus, Navigation, Plus, X } from "lucide-react";
import { useGame } from "../store";
import type { MapPreview } from "../store";
import { SIZE_META, decodeMask, formatCoord, formatDistanceMeters, haversineMeters, inCircle } from "../lib/geo";
import { pointInBoundary } from "../lib/boundary";
import { nearestStation, stationEmoji } from "../lib/external";
import { ordinal } from "../data/questions";
import type { AreaOp, LatLng, Mode } from "../types";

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
  const zoneCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const impossibleCanvasRef = useRef<HTMLCanvasElement | null>(null);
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
  const [travelPrompt, setTravelPrompt] = useState<{ from: LatLng; to: LatLng; minutes: string } | null>(null);
  const prevRemainingRef = useRef(board.remaining);

  const zoneRadiusM = SIZE_META[config.size].zoneRadiusM;
  const hasBoundary = !!config.boundary?.length;
  // Rough percentage of the board covered by alive station zones (for the stats card only;
  // the zones themselves are drawn as true screen-resolution circles, never a raster grid).
  const zoneCoveragePct = useMemo(() => {
    if (!(role === "hider" || phase === "ended")) return 0;
    const alive = decodeMask(board.mask);
    const liveStations = board.stations.filter((_st, i) => alive[i] === 1);
    if (!liveStations.length) return 0;
    const cos = Math.cos((config.center.lat * Math.PI) / 180);
    const r2 = zoneRadiusM * zoneRadiusM;
    const N = 40;
    const { south, north, west, east } = board.bounds;
    let inBoard = 0;
    let covered = 0;
    for (let r = 0; r < N; r++) {
      const lat = south + ((north - south) * (r + 0.5)) / N;
      for (let c = 0; c < N; c++) {
        const lng = west + ((east - west) * (c + 0.5)) / N;
        const p = { lat, lng };
        const insideBoard = config.boundary?.length ? pointInBoundary(config.boundary, p) : inCircle(config.center, config.radiusKm, p);
        if (!insideBoard) continue;
        inBoard++;
        for (const st of liveStations) {
          const dy = (st.lat - lat) * 111195;
          const dx = (st.lng - lng) * 111195 * cos;
          if (dx * dx + dy * dy <= r2) {
            covered++;
            break;
          }
        }
      }
    }
    return inBoard ? (covered / inBoard) * 100 : 0;
  }, [role, phase, board.mask, board.stations, board.bounds, config.center, config.radiusKm, config.boundary, zoneRadiusM]);
  // Manually ruled-out stations also rule out their circular hiding zone: draw each such
  // zone as an inverse radar op (subtract the disc from the possible area).
  const manualZoneOps = useMemo<AreaOp[]>(() => {
    const ids = new Set(board.manualRuledOut ?? []);
    if (!ids.size) return [];
    return board.stations
      .filter((st) => ids.has(st.id))
      .map((st) => ({ kind: "radar", center: { lat: st.lat, lng: st.lng }, radiusM: zoneRadiusM, keepInside: false }));
  }, [board.manualRuledOut, board.stations, zoneRadiusM]);
  const allAreaOps = useMemo(() => [...(board.areaOps ?? []), ...manualZoneOps], [board.areaOps, manualZoneOps]);
  const canManuallyRule = role === "seeker" && phase === "seeking";

  // Moving the seekers: in Try mode, ask for the real travel time (Google Maps or manual)
  // and add it to the round clock. In other modes the marker simply moves.
  const moveSeekers = useCallback((to: LatLng) => {
    const st = useGame.getState();
    const from = st.seeker;
    if (Math.abs(from.lat - to.lat) < 1e-9 && Math.abs(from.lng - to.lng) < 1e-9) return;
    st.setSeeker(to);
    if ((st.config?.playMode ?? "sandbox") === "try" && haversineMeters(from, to) > 2) {
      setTravelPrompt({ from: { lat: from.lat, lng: from.lng }, to: { lat: to.lat, lng: to.lng }, minutes: "" });
    }
  }, []);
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
    map.createPane("impossiblePane");
    const impossiblePane = map.getPane("impossiblePane")!;
    impossiblePane.style.zIndex = "405";
    impossiblePane.style.pointerEvents = "none";
    const impossibleCanvas = L.DomUtil.create("canvas", "impossible-area-canvas", impossiblePane) as HTMLCanvasElement;
    impossibleCanvas.style.position = "absolute";
    impossibleCanvas.style.left = "0";
    impossibleCanvas.style.top = "0";
    impossibleCanvas.style.pointerEvents = "none";
    impossibleCanvasRef.current = impossibleCanvas;
    map.createPane("zonePane");
    const zonePane = map.getPane("zonePane")!;
    zonePane.style.zIndex = "410";
    zonePane.style.pointerEvents = "none";
    const zoneCanvas = L.DomUtil.create("canvas", "zone-area-canvas", zonePane) as HTMLCanvasElement;
    zoneCanvas.style.position = "absolute";
    zoneCanvas.style.left = "0";
    zoneCanvas.style.top = "0";
    zoneCanvas.style.pointerEvents = "none";
    zoneCanvasRef.current = zoneCanvas;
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
    stationGroupRef.current = L.layerGroup().addTo(map);
    previewGroupRef.current = L.layerGroup().addTo(map);

    map.on("click", (e: L.LeafletMouseEvent) => {
      const st = useGame.getState();
      const p = { lat: e.latlng.lat, lng: e.latlng.lng };
      if (st.pickMode === "seeker") {
        moveSeekers(p);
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
      zoneCanvasRef.current = null;
      impossibleCanvasRef.current = null;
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

  const boardSouth = board.bounds.south;
  const boardWest = board.bounds.west;
  const boardNorth = board.bounds.north;
  const boardEast = board.bounds.east;
  const fitBoard = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    // Keyed by the bounds numbers (not the board object): lobby sync replaces the board
    // object on every remote update, which must not re-trigger the whole-board zoom.
    map.fitBounds(
      [
        [boardSouth, boardWest],
        [boardNorth, boardEast],
      ],
      { padding: [44, 44], animate: true },
    );
  }, [boardSouth, boardWest, boardNorth, boardEast]);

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
  }, [config.center.lat, config.center.lng, config.radiusKm, hasBoundary, showStationAreas, phase]);

  // Possible station hiding zones: true circles drawn on a screen-resolution canvas that
  // re-renders on every pan/zoom and clips to the board. No fixed raster grid, so edges stay
  // perfectly round at any zoom; the ink outline is the union's outer boundary only.
  useEffect(() => {
    const map = mapRef.current;
    const canvas = zoneCanvasRef.current;
    if (!map || !canvas) return;
    const fillMask = document.createElement("canvas");
    const layerCanvas = document.createElement("canvas");
    let raf = 0;

    const draw = () => {
      raf = 0;
      const size = map.getSize();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pw = Math.max(1, Math.round(size.x * dpr));
      const ph = Math.max(1, Math.round(size.y * dpr));
      for (const c of [canvas, fillMask, layerCanvas]) {
        if (c.width !== pw || c.height !== ph) {
          c.width = pw;
          c.height = ph;
        }
        c.style.width = `${size.x}px`;
        c.style.height = `${size.y}px`;
      }
      L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, pw, ph);
      if (!showStationAreas) return;

      const alive = decodeMask(board.mask);
      const liveStations = board.stations.filter((_st, i) => alive[i] === 1);
      if (!liveStations.length) return;

      const project = (lat: number, lng: number) => map.latLngToContainerPoint([lat, lng]);
      const boardPath = new Path2D();
      if (hasBoundary) {
        const addRing = (pts: Array<{ lat: number; lng: number }>) => {
          if (!pts.length) return;
          const p0 = project(pts[0].lat, pts[0].lng);
          boardPath.moveTo(p0.x, p0.y);
          for (let i = 1; i < pts.length; i++) {
            const p = project(pts[i].lat, pts[i].lng);
            boardPath.lineTo(p.x, p.y);
          }
          boardPath.closePath();
        };
        for (const ring of config.boundary ?? []) {
          addRing(ring.outer);
          for (const hole of ring.holes) addRing(hole);
        }
      } else {
        const c = project(config.center.lat, config.center.lng);
        const radiusM = config.radiusKm * 1000;
        const north = project(config.center.lat + radiusM / 111195, config.center.lng);
        const east = project(config.center.lat, config.center.lng + radiusM / (111195 * Math.max(0.02, Math.cos((config.center.lat * Math.PI) / 180))));
        boardPath.ellipse(c.x, c.y, Math.max(0.5, Math.abs(east.x - c.x)), Math.max(0.5, Math.abs(north.y - c.y)), 0, 0, Math.PI * 2);
      }

      const pixelsPerMeterAt = (lat: number) => {
        const d = 0.001;
        const y0 = project(lat, 0).y;
        const y1 = project(lat + d, 0).y;
        return Math.abs(y1 - y0) / (d * 111195);
      };
      const circles = liveStations.map((st) => {
        const c = project(st.lat, st.lng);
        return { x: c.x, y: c.y, r: Math.max(0.5, zoneRadiusM * pixelsPerMeterAt(st.lat)) };
      });

      const mctx = fillMask.getContext("2d");
      const lctx = layerCanvas.getContext("2d");
      if (!mctx || !lctx) return;

      // Union fill mask (white, opaque). Overlapping circles simply stay white.
      mctx.setTransform(1, 0, 0, 1, 0, 0);
      mctx.globalCompositeOperation = "source-over";
      mctx.clearRect(0, 0, pw, ph);
      mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      mctx.save();
      mctx.clip(boardPath, "evenodd");
      mctx.fillStyle = "#fff";
      for (const c of circles) {
        mctx.beginPath();
        mctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
        mctx.fill();
      }
      mctx.restore();

      // Lime fill layer: tint the mask and draw it at the zone fill opacity.
      lctx.setTransform(1, 0, 0, 1, 0, 0);
      lctx.globalCompositeOperation = "source-over";
      lctx.clearRect(0, 0, pw, ph);
      lctx.fillStyle = "#c8f05a";
      lctx.fillRect(0, 0, pw, ph);
      lctx.globalCompositeOperation = "destination-in";
      lctx.drawImage(fillMask, 0, 0);
      lctx.globalCompositeOperation = "source-over";
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 0.66;
      ctx.drawImage(layerCanvas, 0, 0);
      ctx.globalAlpha = 1;

      // Ink outline: stroke every circle, then erase everything inside the union mask.
      // Only the outer half of the union boundary survives, so overlaps show no inner arcs.
      lctx.setTransform(1, 0, 0, 1, 0, 0);
      lctx.clearRect(0, 0, pw, ph);
      lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      lctx.save();
      lctx.clip(boardPath, "evenodd");
      lctx.strokeStyle = "#121826";
      lctx.lineWidth = 5.6;
      lctx.lineJoin = "round";
      for (const c of circles) {
        lctx.beginPath();
        lctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
        lctx.stroke();
      }
      lctx.restore();
      lctx.setTransform(1, 0, 0, 1, 0, 0);
      lctx.globalCompositeOperation = "destination-out";
      lctx.drawImage(fillMask, 0, 0);
      lctx.globalCompositeOperation = "source-over";
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 0.95;
      ctx.drawImage(layerCanvas, 0, 0);
      ctx.globalAlpha = 1;
    };

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    draw();
    map.on("move zoom zoomend moveend viewreset resize", schedule);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      map.off("move zoom zoomend moveend viewreset resize", schedule);
    };
  }, [
    board.mask,
    board.stations,
    showStationAreas,
    config.center.lat,
    config.center.lng,
    config.radiusKm,
    config.boundary,
    hasBoundary,
    zoneRadiusM,
  ]);

  // Exact impossible-area overlay: re-rendered at screen resolution on every pan/zoom.
  // Circles, half-planes, polygons and distance buffers are drawn as true vector shapes
  // clipped to the board, so they never show raster staircases at any zoom.
  useEffect(() => {
    const map = mapRef.current;
    const canvas = impossibleCanvasRef.current;
    if (!map || !canvas) return;
    const maskCanvas = document.createElement("canvas");
    const overlayCanvas = document.createElement("canvas");
    const shapeCanvas = document.createElement("canvas");
    let raf = 0;

    const draw = () => {
      raf = 0;
      const size = map.getSize();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pw = Math.max(1, Math.round(size.x * dpr));
      const ph = Math.max(1, Math.round(size.y * dpr));
      for (const c of [canvas, maskCanvas, overlayCanvas, shapeCanvas]) {
        if (c.width !== pw || c.height !== ph) {
          c.width = pw;
          c.height = ph;
        }
        c.style.width = `${size.x}px`;
        c.style.height = `${size.y}px`;
      }
      L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, pw, ph);

      // Endgame: grey out the whole map semi-transparently except the hider's circular
      // hiding zone, then continue drawing the normal question areas/previews on top.
      if (phase === "endgame") {
        const center = map.latLngToContainerPoint([hider.lat, hider.lng]);
        const metersPerPx = (156543.03392 * Math.cos((hider.lat * Math.PI) / 180)) / Math.pow(2, map.getZoom());
        const radiusPx = zoneRadiusM / Math.max(1e-9, metersPerPx);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = "source-over";
        ctx.fillStyle = "rgba(75, 85, 99, 0.55)";
        ctx.fillRect(0, 0, pw, ph);
        // Punch a clear hole for the hiding zone.
        ctx.globalCompositeOperation = "destination-out";
        ctx.beginPath();
        ctx.arc(center.x * dpr, center.y * dpr, radiusPx * dpr, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalCompositeOperation = "source-over";
        // Dashed endgame-zone ring around the visible hiding zone.
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.strokeStyle = "#121826";
        ctx.lineWidth = 2.6;
        ctx.setLineDash([7, 6]);
        ctx.beginPath();
        ctx.arc(center.x, center.y, radiusPx, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      }

      const ops = allAreaOps;
      const previewAreas = mapPreview?.answerAreas ?? [];
      if (!ops.length && !previewAreas.length) return;

      const project = (lat: number, lng: number) => map.latLngToContainerPoint([lat, lng]);
      const boardPath = new Path2D();
      if (hasBoundary) {
        const addRing = (pts: Array<{ lat: number; lng: number }>) => {
          if (!pts.length) return;
          const p0 = project(pts[0].lat, pts[0].lng);
          boardPath.moveTo(p0.x, p0.y);
          for (let i = 1; i < pts.length; i++) {
            const p = project(pts[i].lat, pts[i].lng);
            boardPath.lineTo(p.x, p.y);
          }
          boardPath.closePath();
        };
        for (const ring of config.boundary ?? []) {
          addRing(ring.outer);
          for (const hole of ring.holes) addRing(hole);
        }
      } else {
        const c = project(config.center.lat, config.center.lng);
        const radiusM = config.radiusKm * 1000;
        const north = project(config.center.lat + radiusM / 111195, config.center.lng);
        const east = project(config.center.lat, config.center.lng + radiusM / (111195 * Math.max(0.02, Math.cos((config.center.lat * Math.PI) / 180))));
        boardPath.ellipse(c.x, c.y, Math.max(0.5, Math.abs(east.x - c.x)), Math.max(0.5, Math.abs(north.y - c.y)), 0, 0, Math.PI * 2);
      }

      const mctx = maskCanvas.getContext("2d");
      const octx = overlayCanvas.getContext("2d");
      const sctx = shapeCanvas.getContext("2d");
      if (!mctx || !octx || !sctx) return;

      const fullRect = () => {
        const p = new Path2D();
        p.rect(-10, -10, size.x + 20, size.y + 20);
        return p;
      };
      const ellipseFor = (center: { lat: number; lng: number }, radiusM: number) => {
        const c = project(center.lat, center.lng);
        const north = project(center.lat + radiusM / 111195, center.lng);
        const east = project(center.lat, center.lng + radiusM / (111195 * Math.max(0.02, Math.cos((center.lat * Math.PI) / 180))));
        return { c, rx: Math.max(0.25, Math.abs(east.x - c.x)), ry: Math.max(0.25, Math.abs(north.y - c.y)) };
      };

      // Apply one op's keep region (painted in white on the scratch canvas) to the keep mask:
      // keepInside intersects the mask, otherwise the painted region is subtracted from it.
      const applyShapeLayer = (paint: (s: CanvasRenderingContext2D) => void, keepInside: boolean) => {
        sctx.setTransform(1, 0, 0, 1, 0, 0);
        sctx.globalCompositeOperation = "source-over";
        sctx.globalAlpha = 1;
        sctx.clearRect(0, 0, pw, ph);
        sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        sctx.fillStyle = "#fff";
        sctx.strokeStyle = "#fff";
        sctx.lineJoin = "round";
        sctx.lineCap = "round";
        paint(sctx);
        mctx.save();
        mctx.setTransform(1, 0, 0, 1, 0, 0);
        mctx.globalCompositeOperation = keepInside ? "destination-in" : "destination-out";
        mctx.drawImage(shapeCanvas, 0, 0);
        mctx.restore();
      };

      const pixelsPerMeterAt = (lat: number) => {
        const d = 0.001;
        const y0 = project(lat, 0).y;
        const y1 = project(lat + d, 0).y;
        return Math.abs(y1 - y0) / (d * 111195);
      };

      // Build the keep mask (white = region) for an intersection of area operations.
      const applyOpsToMask = (opsToApply: AreaOp[]) => {
        mctx.save();
        mctx.setTransform(1, 0, 0, 1, 0, 0);
        mctx.globalCompositeOperation = "source-over";
        mctx.globalAlpha = 1;
        mctx.clearRect(0, 0, pw, ph);
        mctx.restore();
        mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        mctx.globalCompositeOperation = "source-over";
        mctx.fillStyle = "#fff";
        mctx.fill(boardPath, "evenodd");

        for (const op of opsToApply) {
          if (op.kind === "radar") {
            const { c, rx, ry } = ellipseFor(op.center, op.radiusM);
            const shape = new Path2D();
            if (op.keepInside) {
              shape.ellipse(c.x, c.y, rx, ry, 0, 0, Math.PI * 2);
            } else {
              shape.rect(-10, -10, size.x + 20, size.y + 20);
              shape.ellipse(c.x, c.y, rx, ry, 0, 0, Math.PI * 2);
            }
            mctx.globalCompositeOperation = "destination-in";
            mctx.fillStyle = "#fff";
            mctx.fill(shape, op.keepInside ? "nonzero" : "evenodd");
          } else if (op.kind === "thermometer") {
            const a = project(op.from.lat, op.from.lng);
            const b = project(op.to.lat, op.to.lng);
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const len = Math.hypot(dx, dy);
            if (len < 1e-6) {
              if (!op.keepHotter) mctx.clearRect(0, 0, size.x, size.y);
              continue;
            }
            const nx = dx / len;
            const ny = dy / len;
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2;
            const B = (size.x + size.y) * 4;
            const sign = op.keepHotter ? 1 : -1;
            const px = -ny;
            const py = nx;
            const half = new Path2D();
            half.moveTo(mx + px * B, my + py * B);
            half.lineTo(mx - px * B, my - py * B);
            half.lineTo(mx - px * B + nx * sign * B, my - py * B + ny * sign * B);
            half.lineTo(mx + px * B + nx * sign * B, my + py * B + ny * sign * B);
            half.closePath();
            mctx.globalCompositeOperation = "destination-in";
            mctx.fillStyle = "#fff";
            mctx.fill(half);
          } else if (op.kind === "coord") {
            const band = new Path2D();
            if (op.axis === "lat") {
              const yA = project(op.floor, 0).y;
              const yB = project(op.floor + 1, 0).y;
              band.rect(-10, Math.min(yA, yB), size.x + 20, Math.abs(yB - yA));
            } else {
              const xA = project(0, op.floor).x;
              const xB = project(0, op.floor + 1).x;
              band.rect(Math.min(xA, xB), -10, Math.abs(xB - xA), size.y + 20);
            }
            mctx.globalCompositeOperation = "destination-in";
            mctx.fillStyle = "#fff";
            if (op.same) {
              mctx.fill(band);
            } else {
              const p = fullRect();
              p.addPath(band);
              mctx.fill(p, "evenodd");
            }
          } else if (op.kind === "polygons") {
            applyShapeLayer((s) => {
              for (const poly of op.polygons) {
                if (!poly.length) continue;
                const path = new Path2D();
                for (const ring of poly) {
                  if (!ring.length) continue;
                  const first = project(ring[0].lat, ring[0].lng);
                  path.moveTo(first.x, first.y);
                  for (let i = 1; i < ring.length; i++) {
                    const q = project(ring[i].lat, ring[i].lng);
                    path.lineTo(q.x, q.y);
                  }
                  path.closePath();
                }
                s.fill(path, "evenodd");
              }
            }, op.keepInside);
          } else if (op.kind === "buffer") {
            if (!Number.isFinite(op.radiusM) || op.radiusM < 0) continue;
            applyShapeLayer((s) => {
              const circle = (lat: number, lng: number, radiusPx: number) => {
                const p = project(lat, lng);
                s.beginPath();
                s.arc(p.x, p.y, radiusPx, 0, Math.PI * 2);
                s.fill();
              };
              for (const pt of op.points) circle(pt.lat, pt.lng, Math.max(0.35, op.radiusM * pixelsPerMeterAt(pt.lat)));
              for (const path of op.paths) {
                if (!path.length) continue;
                const radiusPx = Math.max(0.35, op.radiusM * pixelsPerMeterAt(path[0].lat));
                if (path.length === 1) {
                  circle(path[0].lat, path[0].lng, radiusPx);
                  continue;
                }
                s.lineWidth = radiusPx * 2;
                const p = new Path2D();
                const first = project(path[0].lat, path[0].lng);
                p.moveTo(first.x, first.y);
                for (let i = 1; i < path.length; i++) {
                  const q = project(path[i].lat, path[i].lng);
                  p.lineTo(q.x, q.y);
                }
                s.stroke(p);
              }
            }, op.keepInside);
          }
          mctx.globalCompositeOperation = "source-over";
        }
      };

      // Permanent impossible area ruled out by answered questions (grey).
      if (ops.length) {
        applyOpsToMask(ops);
        octx.setTransform(dpr, 0, 0, dpr, 0, 0);
        octx.globalCompositeOperation = "source-over";
        octx.clearRect(0, 0, size.x, size.y);
        octx.fillStyle = "#6b7280";
        octx.fill(boardPath, "evenodd");
        octx.globalCompositeOperation = "destination-out";
        octx.drawImage(maskCanvas, 0, 0, size.x, size.y);
        octx.globalCompositeOperation = "source-over";

        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 0.36;
        ctx.drawImage(overlayCanvas, 0, 0);
        ctx.globalAlpha = 1;
      }

      // Colored preview regions showing where each possible answer option would be true.
      for (const area of previewAreas) {
        if (!area.ops.length) continue;
        applyOpsToMask(area.ops);
        octx.save();
        octx.setTransform(1, 0, 0, 1, 0, 0);
        octx.globalCompositeOperation = "source-over";
        octx.clearRect(0, 0, pw, ph);
        octx.fillStyle = area.color;
        octx.fillRect(0, 0, pw, ph);
        octx.globalCompositeOperation = "destination-in";
        octx.drawImage(maskCanvas, 0, 0);
        octx.globalCompositeOperation = "source-over";
        octx.restore();

        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = area.opacity ?? 0.24;
        ctx.drawImage(overlayCanvas, 0, 0);
        ctx.globalAlpha = 1;
      }
    };

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    draw();
    map.on("move zoom zoomend moveend viewreset resize", schedule);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      map.off("move zoom zoomend moveend viewreset resize", schedule);
    };
  }, [
    allAreaOps,
    mapPreview?.answerAreas,
    phase,
    hider.lat,
    hider.lng,
    zoneRadiusM,
    config.center.lat,
    config.center.lng,
    config.radiusKm,
    config.boundary,
    hasBoundary,
  ]);

  // Hider mode frames the hideout's hiding zone as the default view. The user can
  // still pan/zoom freely; we only refit when entering hider mode or changing hideout.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (phase === "endgame") {
      // Endgame zooms the map into just the hider's hiding zone (once per entry/zone).
      const key = `endgame:${hider.lat.toFixed(6)},${hider.lng.toFixed(6)}:${zoneRadiusM}`;
      prevRoleRef.current = role;
      if (lastHideoutFocusRef.current === key) return;
      lastHideoutFocusRef.current = key;
      map.fitBounds(L.latLng(hider.lat, hider.lng).toBounds(zoneRadiusM * 2), { padding: [16, 16], animate: true });
      return;
    }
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
        moveSeekers({ lat: ll.lat, lng: ll.lng });
      });
      seekerRef.current = m;
    } else {
      seekerRef.current.setLatLng([seeker.lat, seeker.lng]);
    }
  }, [seeker.lat, seeker.lng]);

  // Station dots stay on the map; ruled-out stations appear dimmed instead of vanishing.
  // In the seeker view clicking a station toggles "we ruled this out": the station is
  // eliminated and its circular hiding zone is greyed out as impossible area.
  useEffect(() => {
    const group = stationGroupRef.current;
    if (!group) return;
    group.clearLayers();
    const mask = decodeMask(board.mask);
    const manual = new Set(board.manualRuledOut ?? []);
    const auto = new Set(board.autoRuledOut ?? []);
    const canMark = role === "seeker" && phase === "seeking";
    board.stations.forEach((st, i) => {
      if (mask[i] !== 1) {
        const manualZone = manual.has(st.id);
        const autoOut = auto.has(st.id);
        const tip = canMark
          ? manualZone
            ? `${stationEmoji(st.kind)} ${st.name} · zone ruled out — click to restore${autoOut ? " (station still ruled out by an answer)" : ""}`
            : `${stationEmoji(st.kind)} ${st.name} · station ruled out — click to rule out its hiding zone`
          : `${stationEmoji(st.kind)} ${st.name} · ruled out`;
        const marker = L.circleMarker([st.lat, st.lng], {
          pane: "stationPane",
          radius: manualZone ? 4 : 3,
          color: manualZone ? "#7c2d12" : "#121826",
          weight: manualZone ? 1.5 : 1,
          opacity: manualZone ? 0.9 : 0.4,
          fillColor: manualZone ? "#9ca3af" : "#fffdf8",
          fillOpacity: manualZone ? 0.9 : 0.45,
          dashArray: manualZone ? "2 2" : undefined,
        });
        marker.bindTooltip(tip, { direction: "top", offset: [0, -5], className: "poi-tooltip", opacity: 1 });
        marker.on("click", (ev: L.LeafletMouseEvent) => {
          L.DomEvent.stopPropagation(ev);
          const stState = useGame.getState();
          if (stState.role === "seeker" && stState.phase === "seeking") stState.toggleStationRuledOut(st.id);
        });
        marker.addTo(group);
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
      marker.bindTooltip(`${stationEmoji(st.kind)} ${st.name}${canMark ? " · click to rule out" : ""}`, {
        direction: "top",
        offset: [0, -5],
        className: "poi-tooltip",
        opacity: 1,
      });
      marker.on("click", (ev: L.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(ev);
        const stState = useGame.getState();
        if (stState.role === "hider" && (stState.phase === "seeking" || stState.phase === "moving")) {
          stState.setHider({ lat: st.lat, lng: st.lng }, { stationId: st.id });
          stState.setPickMode(null);
        } else if (stState.role === "seeker" && stState.phase === "seeking") {
          stState.toggleStationRuledOut(st.id);
        }
      });
      marker.addTo(group);
    });
  }, [board.mask, board.stations, board.manualRuledOut, board.autoRuledOut, role, phase, hider.lat, hider.lng, zoneRadiusM]);

  // Hider marker + hideout zone
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (showHider) {
      if (!hiderRef.current) {
        const m = L.marker([hider.lat, hider.lng], {
          icon: HIDER_ICON,
          draggable: role === "hider" && (phase === "seeking" || phase === "moving"),
          zIndexOffset: 1100,
        }).addTo(map);
        m.on("dragend", () => {
          const ll = m.getLatLng();
          useGame.getState().setHider({ lat: ll.lat, lng: ll.lng });
          // Snap the marker back to the resolved station (including when it stays in the old
          // station's overlapping zone and setHider keeps the current hideout unchanged).
          const cur = useGame.getState().hider;
          m.setLatLng([cur.lat, cur.lng]);
        });
        hiderRef.current = m;
      } else {
        hiderRef.current.setLatLng([hider.lat, hider.lng]);
        if (hiderRef.current.dragging) {
          if (role === "hider" && (phase === "seeking" || phase === "moving")) hiderRef.current.dragging.enable();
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
          moveSeekers(p);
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
      <div className={`map-stats glass ${phase === "endgame" ? "endgame" : ""}`}>
        <div className="map-stats-top">
          <span className="map-stats-kicker">{phase === "endgame" ? "Endgame · open station zones" : "Open station zones"}</span>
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
            {phase === "endgame" ? " · inside the grey hiding zone" : showStationAreas ? ` · zones cover ${Math.round(zoneCoveragePct)}% of the board` : ""}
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
        {canManuallyRule && (
          <span>
            <i className="legend-dot ruled" /> Ruled out · click
          </span>
        )}
        {mapPreview?.answerAreas && mapPreview.answerAreas.length > 0 && (
          <>
            <span className="admin-legend-head">Answer areas</span>
            {mapPreview.answerAreas.map((a, i) => (
              <span key={`${a.option}-${i}`}>
                <i className="legend-swatch" style={{ background: a.color }} /> {a.option}
              </span>
            ))}
          </>
        )}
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

      {travelPrompt && (
        <div className="travel-prompt" role="dialog" aria-label="Travel time">
          <div className="travel-head">
            <span className="travel-icon">
              <Navigation size={16} />
            </span>
            <div>
              <span className="travel-kicker">TRY MODE · TRAVEL TIME</span>
              <strong>How long did the trip take?</strong>
            </div>
            <button type="button" className="travel-close" onClick={() => setTravelPrompt(null)} aria-label="Skip travel time">
              <X size={15} />
            </button>
          </div>
          <div className="travel-route">
            <span>
              <i className="travel-dot from" /> {formatCoord(travelPrompt.from)}
            </span>
            <span className="travel-arrow">→</span>
            <span>
              <i className="travel-dot to" /> {formatCoord(travelPrompt.to)}
            </span>
          </div>
          <a
            className="travel-maps-link"
            target="_blank"
            rel="noreferrer"
            href={`https://www.google.com/maps/dir/?api=1&origin=${travelPrompt.from.lat},${travelPrompt.from.lng}&destination=${travelPrompt.to.lat},${travelPrompt.to.lng}&travelmode=transit`}
          >
            Check time on Google Maps ↗
          </a>
          <label className="travel-input-label" htmlFor="travel-minutes">
            Time it took you
          </label>
          <div className="travel-input-row">
            <input
              id="travel-minutes"
              type="number"
              min={0}
              step="any"
              value={travelPrompt.minutes}
              autoFocus
              onChange={(e) => setTravelPrompt((p) => (p ? { ...p, minutes: e.target.value } : p))}
              placeholder="0"
              aria-label="Travel time in minutes"
            />
            <span>min</span>
          </div>
          <div className="travel-actions">
            <button type="button" className="btn ghost" onClick={() => setTravelPrompt(null)}>
              Skip
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={!Number.isFinite(Number(travelPrompt.minutes)) || Number(travelPrompt.minutes) <= 0}
              onClick={() => {
                useGame.getState().addTravelMinutes(Number(travelPrompt.minutes));
                setTravelPrompt(null);
              }}
            >
              Add to clock
            </button>
          </div>
          <p className="travel-foot">The entered travel time is added to the round clock.</p>
        </div>
      )}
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


