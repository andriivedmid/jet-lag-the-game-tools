import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { Bounds, LatLng, TransitStation, Units } from "../types";
import type { BoundaryRing } from "../lib/boundary";
import { boundsFor, formatDistanceMeters } from "../lib/geo";
import { stationEmoji } from "../lib/external";
import { LocateFixed, Maximize2 } from "lucide-react";

export type SetupTarget = "center" | "seeker" | "hider" | null;

interface Props {
  center: LatLng;
  radiusKm: number;
  /** City boundary polygon; when present it replaces the circular board. */
  boundary?: BoundaryRing[];
  boardBounds?: Bounds;
  boardLabel?: string;
  seeker: LatLng;
  hider: LatLng;
  units: Units;
  stations: TransitStation[];
  stationsLoading?: boolean;
  pickTarget: SetupTarget;
  fitKey: string;
  onMapClick: (p: LatLng) => void;
  /** Return the snapped position to show, or null to snap the marker back. */
  onDrag: (target: "seeker" | "hider", p: LatLng) => LatLng | null;
}

const seekerIcon = L.divIcon({
  className: "setup-marker-wrap",
  html: `<div class="seeker-marker setup"><span class="pulse"></span><span class="core"></span></div>`,
  iconSize: [34, 34],
  iconAnchor: [17, 17],
});
const hiderIcon = L.divIcon({
  className: "setup-marker-wrap",
  html: `<div class="hider-pin"><span class="hider-emoji">🫣</span></div>`,
  iconSize: [40, 40],
  iconAnchor: [20, 36],
});
const centerIcon = L.divIcon({
  className: "setup-marker-wrap",
  html: `<div class="center-cross"></div>`,
  iconSize: [26, 26],
  iconAnchor: [13, 13],
});

export default function SetupMap({
  center,
  radiusKm,
  boundary,
  boardBounds,
  boardLabel,
  seeker,
  hider,
  units,
  stations,
  stationsLoading,
  pickTarget,
  fitKey,
  onMapClick,
  onDrag,
}: Props) {
  const elRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const boardRef = useRef<L.Circle | null>(null);
  const boundaryGroupRef = useRef<L.LayerGroup | null>(null);
  const stationsGroupRef = useRef<L.LayerGroup | null>(null);
  const seekerRef = useRef<L.Marker | null>(null);
  const hiderRef = useRef<L.Marker | null>(null);
  const centerRef = useRef<L.Marker | null>(null);
  const clickCb = useRef(onMapClick);
  const dragCb = useRef(onDrag);
  clickCb.current = onMapClick;
  dragCb.current = onDrag;

  const hasBoundary = !!boundary?.length;
  const bounds: Bounds = boardBounds ?? boundsFor(center, radiusKm);
  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;
  const seekerPosRef = useRef(seeker);
  seekerPosRef.current = seeker;
  const hiderPosRef = useRef(hider);
  hiderPosRef.current = hider;

  useEffect(() => {
    if (!elRef.current || mapRef.current) return;
    const map = L.map(elRef.current, {
      zoomControl: false,
      attributionControl: true,
      doubleClickZoom: true,
      scrollWheelZoom: true,
    }).setView([center.lat, center.lng], 12);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      subdomains: "abc",
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
    map.on("click", (e: L.LeafletMouseEvent) => {
      clickCb.current({ lat: e.latlng.lat, lng: e.latlng.lng });
    });
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      boardRef.current = null;
      boundaryGroupRef.current = null;
      stationsGroupRef.current = null;
      seekerRef.current = null;
      hiderRef.current = null;
      centerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Circular board (hidden when a city boundary is active)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (hasBoundary) {
      if (boardRef.current) {
        boardRef.current.remove();
        boardRef.current = null;
      }
      return;
    }
    if (!boardRef.current) {
      boardRef.current = L.circle([center.lat, center.lng], {
        radius: radiusKm * 1000,
        color: "#121826",
        weight: 2,
        dashArray: "7 7",
        fillColor: "#c8f05a",
        fillOpacity: 0.16,
        interactive: false,
      }).addTo(map);
    } else {
      boardRef.current.setLatLng([center.lat, center.lng]);
      boardRef.current.setRadius(radiusKm * 1000);
    }
  }, [center.lat, center.lng, radiusKm, hasBoundary]);

  // City boundary polygon
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!boundaryGroupRef.current) boundaryGroupRef.current = L.layerGroup().addTo(map);
    const group = boundaryGroupRef.current;
    group.clearLayers();
    if (!boundary?.length) return;
    for (const ring of boundary) {
      const latlngs: Array<Array<[number, number]>> = [
        ring.outer.map((p) => [p.lat, p.lng] as [number, number]),
        ...ring.holes.map((h) => h.map((p) => [p.lat, p.lng] as [number, number])),
      ];
      L.polygon(latlngs, {
        color: "#121826",
        weight: 2,
        dashArray: "7 7",
        fillColor: "#c8f05a",
        fillOpacity: 0.16,
        interactive: false,
      }).addTo(group);
    }
  }, [boundary]);

  // Transit station dots
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!stationsGroupRef.current) stationsGroupRef.current = L.layerGroup().addTo(map);
    const group = stationsGroupRef.current;
    group.clearLayers();
    for (const s of stations) {
      const marker = L.circleMarker([s.lat, s.lng], {
        radius: 4,
        color: "#121826",
        weight: 1.3,
        fillColor: "#ffd05a",
        fillOpacity: 1,
      });
      marker.bindTooltip(`${stationEmoji(s.kind)} ${s.name}`, { direction: "top", offset: [0, -4], className: "poi-tooltip", opacity: 1 });
      marker.addTo(group);
    }
  }, [stations]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.fitBounds(
      [
        [bounds.south, bounds.west],
        [bounds.north, bounds.east],
      ],
      { padding: [28, 28], animate: true, maxZoom: 14 },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  // Centre marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!centerRef.current) {
      centerRef.current = L.marker([center.lat, center.lng], { icon: centerIcon, interactive: false, zIndexOffset: 300 }).addTo(map);
    } else centerRef.current.setLatLng([center.lat, center.lng]);
  }, [center.lat, center.lng]);

  // Seeker marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!seekerRef.current) {
      const m = L.marker([seeker.lat, seeker.lng], { icon: seekerIcon, draggable: true, zIndexOffset: 800 }).addTo(map);
      m.on("dragend", () => {
        const ll = m.getLatLng();
        const p = { lat: ll.lat, lng: ll.lng };
        const snapped = dragCb.current("seeker", p);
        if (snapped) m.setLatLng([snapped.lat, snapped.lng]);
        else {
          const cur = seekerPosRef.current;
          m.setLatLng([cur.lat, cur.lng]);
        }
      });
      seekerRef.current = m;
    } else seekerRef.current.setLatLng([seeker.lat, seeker.lng]);
  }, [seeker.lat, seeker.lng]);

  // Hider marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!hiderRef.current) {
      const m = L.marker([hider.lat, hider.lng], { icon: hiderIcon, draggable: true, zIndexOffset: 900 }).addTo(map);
      m.on("dragend", () => {
        const ll = m.getLatLng();
        const p = { lat: ll.lat, lng: ll.lng };
        const snapped = dragCb.current("hider", p);
        if (snapped) m.setLatLng([snapped.lat, snapped.lng]);
        else {
          const cur = hiderPosRef.current;
          m.setLatLng([cur.lat, cur.lng]);
        }
      });
      hiderRef.current = m;
    } else hiderRef.current.setLatLng([hider.lat, hider.lng]);
  }, [hider.lat, hider.lng]);

  // Cursor class when picking
  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    el.classList.toggle("picking", !!pickTarget);
    return () => {
      el.classList.remove("picking");
    };
  }, [pickTarget]);

  const zoom = (delta: number) => mapRef.current?.zoomIn(delta, { animate: true });
  const fit = () =>
    mapRef.current?.fitBounds(
      [
        [bounds.south, bounds.west],
        [bounds.north, bounds.east],
      ],
      { padding: [28, 28], animate: true },
    );

  return (
    <div className="setup-map-wrap">
      <div ref={elRef} className="leaflet-host setup-map" aria-label="Board preview map" />
      <div className="setup-map-topline">
        <span className="chip on-map">
          {hasBoundary ? <span className="chip-emoji">🏙️</span> : <Maximize2 size={13} />}
          <span className="chip-text">{boardLabel ?? (hasBoundary ? "City boundary" : `Board ≈ ${formatDistanceMeters(radiusKm * 2000, units, 0)} across`)}</span>
        </span>
        <div className="map-mini-controls">
          <button type="button" className="icon-btn map" onClick={() => zoom(1)} aria-label="Zoom in">
            +
          </button>
          <button type="button" className="icon-btn map" onClick={() => zoom(-1)} aria-label="Zoom out">
            −
          </button>
          <button type="button" className="icon-btn map" onClick={fit} aria-label="Fit board">
            <LocateFixed size={15} />
          </button>
        </div>
      </div>
      <div className="setup-map-hint">
        {stationsLoading && `Finding transit stations inside the ${hasBoundary ? "city boundary" : "circle"}…`}
        {!stationsLoading && pickTarget === "center" && "Click the map to move the circular board"}
        {!stationsLoading && pickTarget === "seeker" && `Click inside the ${hasBoundary ? "boundary" : "circle"} to place the seekers' start`}
        {!stationsLoading && pickTarget === "hider" && `Click inside the ${hasBoundary ? "boundary" : "circle"} — the hideout snaps to the nearest station`}
        {!stationsLoading &&
          !pickTarget &&
          (stations.length
            ? `${stations.length} transit stations in play`
            : hasBoundary
              ? "Drag the pins or pick new player spots on the map"
              : "Click the map to move the board, or drag the pins")}
      </div>
      <div className="setup-map-legend">
        <span>
          <i className="dot seeker" /> Seekers start
        </span>
        <span>
          <i className="dot hider" /> Hideout station
        </span>
        <span>
          <i className="dot station" /> Transit stations
        </span>
        <span>
          <i className="dot board" /> {hasBoundary ? "City boundary" : "Circular board"}
        </span>
      </div>
    </div>
  );
}
