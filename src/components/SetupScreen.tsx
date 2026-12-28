import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronRight,
  Crosshair,
  Dices,
  Info,
  LoaderCircle,
  MapPin,
  Navigation,
  RefreshCw,
  Search,
  Sparkles,
  Target,
  Trophy,
  Users,
  Zap,
} from "lucide-react";
import { useGame } from "../store";
import type { GameConfig, GameSize, LatLng, Mode, PlayMode, Role, TransitKind, TransitStation, Units } from "../types";
import { PLACE_PRESETS, type PlacePreset } from "../data/presets";
import { PLAY_MODE_NAMES } from "../data/playModes";
import { clearLobbySession, joinLobby, useLobby } from "../lib/lobby";
import { shortBuildId } from "../lib/appVersion";
import { TRANSIT_FILTERS, activeStationsForTypes, normalizeTransitTypes } from "../data/transit";
import {
  SIZE_META,
  boundsFor,
  formatClock,
  formatCoord,
  haversineMeters,
  inCircle,
} from "../lib/geo";
import {
  fetchCityBoundary,
  fetchTransitStations,
  fetchTransitStationsInBoundary,
  nearestStation,
  reverseGeocode,
  searchPlaces,
  stationEmoji,
  type GeocodeResult,
} from "../lib/external";
import { boundaryBounds, padBounds, pointInBoundary, recommendGameSize, sqMiFromSqKm } from "../lib/boundary";
import { MODE_META } from "../data/questions";
import { baseDeckSummary } from "../data/cards";
import SetupMap, { type SetupTarget } from "./SetupMap";
import Logo from "./Logo";

function initialConfig(prev: GameConfig | null): GameConfig {
  if (prev) {
    const wasCity = !!prev.boundary?.length;
    // The default playing area is always a circle; a previous city board becomes a circle
    // around the same place, with "Use city boundary" available to switch back.
    return {
      ...prev,
      playMode: prev.playMode ?? "play",
      playRole: prev.playRole ?? "seeker",
      transitTypes: normalizeTransitTypes(prev.transitTypes),
      boundary: undefined,
      boundaryName: undefined,
      boundaryOsmId: undefined,
      boundaryBounds: undefined,
      boundaryAreaSqMi: undefined,
      autoSize: false,
      radiusKm: wasCity ? SIZE_META[prev.size].defaultRadiusKm : prev.radiusKm,
    };
  }
  const first = PLACE_PRESETS[0];
  const center = { lat: first.lat, lng: first.lng, label: first.fullLabel };
  const radiusKm = SIZE_META.small.defaultRadiusKm;
  return {
    mode: "expert",
    playMode: "play",
    playRole: "seeker",
    size: "small",
    units: "imperial",
    center,
    radiusKm,
    seekerStart: { lat: center.lat, lng: center.lng },
    hiderStart: { lat: center.lat, lng: center.lng },
    hiderName: "Hider",
    seekerName: "Seekers",
    transitTypes: normalizeTransitTypes(undefined),
  };
}

interface CityInput {
  osmId: number;
  extraOsmIds?: number[];
  name: string;
  fullLabel: string;
  lat: number;
  lng: number;
}

function cityInputFromPreset(p: PlacePreset): CityInput {
  return { osmId: p.osmId, extraOsmIds: p.extraOsmIds, name: p.label, fullLabel: p.fullLabel, lat: p.lat, lng: p.lng };
}

/** Which city boundary the "Use city boundary" button should load for the current circle/board. */
function initialCityChoice(prev: GameConfig | null): CityInput | null {
  if (prev?.boundary?.length && prev.boundaryOsmId) {
    const preset = PLACE_PRESETS.find((p) => p.osmId === prev.boundaryOsmId);
    return {
      osmId: prev.boundaryOsmId,
      extraOsmIds: preset?.extraOsmIds,
      name: prev.boundaryName ?? prev.center.label.split(",")[0],
      fullLabel: prev.center.label,
      lat: prev.center.lat,
      lng: prev.center.lng,
    };
  }
  const preset = prev
    ? PLACE_PRESETS.find((p) => Math.abs(p.lat - prev.center.lat) < 1e-4 && Math.abs(p.lng - prev.center.lng) < 1e-4)
    : PLACE_PRESETS[0];
  return preset ? cityInputFromPreset(preset) : null;
}

export default function SetupScreen() {
  const prevConfig = useGame((s) => s.config);
  const leaderboard = useGame((s) => s.leaderboard);
  const newGame = useGame((s) => s.newGame);
  const pushToast = useGame((s) => s.pushToast);

  const [cfg, setCfg] = useState<GameConfig>(() => initialConfig(prevConfig));
  const [autoAnswer, setAutoAnswer] = useState(true);
  const [joinCode, setJoinCode] = useState(() => {
    try {
      return (new URLSearchParams(window.location.search).get("lobby") ?? "").trim().toUpperCase();
    } catch {
      return "";
    }
  });
  const lobby = useLobby();
  const [pickTarget, setPickTarget] = useState<SetupTarget>(null);
  const [fitKey, setFitKey] = useState(() => `${cfg.center.lat.toFixed(3)},${cfg.center.lng.toFixed(3)}`);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchErr, setSearchErr] = useState<string | null>(null);
  const [locating, setLocating] = useState<"center" | "seeker" | "hider" | null>(null);
  const searchSeq = useRef(0);

  const [allStations, setAllStations] = useState<TransitStation[]>([]);
  const [stationsStatus, setStationsStatus] = useState<"loading" | "ready" | "error">("loading");
  const [stationsError, setStationsError] = useState<string | null>(null);
  const [stationsTruncated, setStationsTruncated] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [cityLoading, setCityLoading] = useState(false);
  const [cityLoadingName, setCityLoadingName] = useState<string | null>(null);
  const [cityChoice, setCityChoice] = useState<CityInput | null>(() => initialCityChoice(prevConfig));
  const loadSeq = useRef(0);
  const citySeqRef = useRef(0);
  const lastCenterKeyRef = useRef<string | null>(null);
  const forceNextLoadRef = useRef(false);
  const cityAbortRef = useRef<AbortController | null>(null);
  const stationsAbortRef = useRef<AbortController | null>(null);

  const cityMode = !!cfg.boundary?.length;
  const circleBounds = useMemo(() => boundsFor(cfg.center, cfg.radiusKm), [cfg.center, cfg.radiusKm]);
  const bounds = cfg.boundaryBounds ?? circleBounds;
  const stationsKey = cityMode
    ? `city:${cfg.boundaryOsmId ?? "x"}:${cfg.boundary?.length ?? 0}`
    : `circle:${cfg.center.lat.toFixed(5)},${cfg.center.lng.toFixed(5)},${cfg.radiusKm.toFixed(4)}`;
  const deckSummary = useMemo(() => baseDeckSummary(cfg.mode), [cfg.mode]);
  const sortedBoard = useMemo(() => [...leaderboard].sort((a, b) => b.totalSec - a.totalSec), [leaderboard]);
  const presetMatch = cityChoice
    ? PLACE_PRESETS.find((p) => p.osmId === cityChoice.osmId && (p.extraOsmIds?.length ?? 0) === (cityChoice.extraOsmIds?.length ?? 0))
    : undefined;
  const activeTypes = useMemo(() => normalizeTransitTypes(cfg.transitTypes), [cfg.transitTypes]);
  // Stations in play = loaded stations matching the selected transit types. On boards with
  // express/light-rail trams (e.g. Kyiv T1–T5) "Trams" only includes those stations, not
  // ordinary on-street tram stops; street-tram-only boards still use their tram stops.
  const stations = useMemo(() => activeStationsForTypes(allStations, activeTypes), [allStations, activeTypes]);
  const typeCounts = useMemo(() => {
    const counts: Partial<Record<TransitKind, number>> = {};
    for (const f of TRANSIT_FILTERS) counts[f.key] = activeStationsForTypes(allStations, [f.key]).length;
    return counts;
  }, [allStations]);

  const hiderStation = useMemo(() => (stations.length ? nearestStation(stations, cfg.hiderStart) : null), [stations, cfg.hiderStart]);
  const hiderAligned = !!hiderStation && haversineMeters(hiderStation, cfg.hiderStart) <= 15;
  const inPlayArea = (p: LatLng) => (cityMode ? pointInBoundary(cfg.boundary!, p) : inCircle(cfg.center, cfg.radiusKm, p));
  const seekerInside = inPlayArea(cfg.seekerStart);
  const stationsReady = stationsStatus === "ready" && stations.length > 0;
  const canStart = stationsReady && hiderAligned && seekerInside;
  // Automatic size for city boards: area band + station-count band (rulebook principles).
  const autoInfo = useMemo(
    () => (cityMode ? recommendGameSize(cfg.boundaryAreaSqMi ?? 0, stations.length) : null),
    [cityMode, cfg.boundaryAreaSqMi, stations.length],
  );
  const autoMismatch = !!autoInfo && (cfg.size !== autoInfo.size || cfg.autoSize !== true);

  function toggleTransitType(kind: TransitKind) {
    setCfg((c) => {
      const cur = normalizeTransitTypes(c.transitTypes);
      const active = cur.includes(kind);
      if (active && cur.length === 1) return c; // keep at least one type selected
      const next = active ? cur.filter((k) => k !== kind) : [...cur, kind];
      return { ...c, transitTypes: normalizeTransitTypes(next) };
    });
  }

  function update(patch: Partial<GameConfig>) {
    setCfg((c) => ({ ...c, ...patch }));
  }

  function bumpFit(center: LatLng) {
    setFitKey(`${center.lat.toFixed(4)},${center.lng.toFixed(4)}:${Date.now()}`);
  }

  function clearCityFields(c: GameConfig): GameConfig {
    return {
      ...c,
      boundary: undefined,
      boundaryName: undefined,
      boundaryOsmId: undefined,
      boundaryBounds: undefined,
      boundaryAreaSqMi: undefined,
      autoSize: false,
    };
  }

  /** Abort the in-flight city boundary lookup and invalidate its result. */
  function cancelCityFetch() {
    citySeqRef.current += 1;
    cityAbortRef.current?.abort();
    cityAbortRef.current = null;
    setCityLoading(false);
    setCityLoadingName(null);
  }

  /** Abort the in-flight station lookup and ignore any late response from the old board. */
  function cancelStationSearch() {
    loadSeq.current += 1;
    stationsAbortRef.current?.abort();
    stationsAbortRef.current = null;
  }

  function setLocation(center: LatLng & { label: string }) {
    cancelCityFetch();
    cancelStationSearch();
    setCityChoice(null); // arbitrary point — no known city boundary to switch to
    setCfg((c) => ({
      ...clearCityFields(c),
      center,
      // Leaving a city boundary for a point/circle adopts the default radius for the current size.
      radiusKm: c.boundary?.length ? SIZE_META[c.size].defaultRadiusKm : c.radiusKm,
      seekerStart: { lat: center.lat, lng: center.lng },
      hiderStart: { lat: center.lat, lng: center.lng },
    }));
    setPickTarget(null);
    bumpFit(center);
    // Restart the station lookup even if the circle key happened to be unchanged.
    setReloadTick((t) => t + 1);
  }

  function chooseSize(size: GameSize) {
    if (cityMode) return; // size is chosen automatically from the city boundary
    setCfg((c) => {
      const radiusKm = SIZE_META[size].defaultRadiusKm;
      return {
        ...c,
        size,
        autoSize: false,
        radiusKm,
        seekerStart: inCircle(c.center, radiusKm, c.seekerStart) ? c.seekerStart : { lat: c.center.lat, lng: c.center.lng },
      };
    });
    setFitKey(`${cfg.center.lat.toFixed(4)},${cfg.center.lng.toFixed(4)},${size}`);
  }

  function changeRadius(radiusKm: number) {
    if (cityMode) return;
    const clamped = Math.min(120, Math.max(0.5, radiusKm));
    setCfg((c) => ({
      ...c,
      radiusKm: clamped,
      seekerStart: inCircle(c.center, clamped, c.seekerStart) ? c.seekerStart : { lat: c.center.lat, lng: c.center.lng },
    }));
  }

  function switchToCircle() {
    cancelCityFetch();
    cancelStationSearch();
    setCfg((c) => {
      const radiusKm = SIZE_META[c.size].defaultRadiusKm;
      return {
        ...clearCityFields(c),
        radiusKm,
        seekerStart: { lat: c.center.lat, lng: c.center.lng },
        hiderStart: { lat: c.center.lat, lng: c.center.lng },
      };
    });
    setPickTarget(null);
    setFitKey(`${cfg.center.lat.toFixed(4)},${cfg.center.lng.toFixed(4)},circle:${Date.now()}`);
  }

  async function loadCity(input: CityInput) {
    cancelCityFetch();
    cancelStationSearch();
    const seq = ++citySeqRef.current;
    const ctrl = new AbortController();
    cityAbortRef.current = ctrl;
    setCityLoading(true);
    setCityLoadingName(input.name);
    setStationsStatus("loading");
    setStationsError(null);
    setStationsTruncated(false);
    setAllStations([]);
    setPickTarget(null);
    try {
      const boundary = await fetchCityBoundary([input.osmId, ...(input.extraOsmIds ?? [])], { lat: input.lat, lng: input.lng }, false, ctrl.signal);
      if (ctrl.signal.aborted || seq !== citySeqRef.current) return;
      const areaSqMi = sqMiFromSqKm(boundary.areaKm2);
      const padded = padBounds(boundary.bounds, 0.035);
      setCityChoice(input);
      setCfg((c) => ({
        ...c,
        center: { lat: input.lat, lng: input.lng, label: input.fullLabel },
        boundary: boundary.rings,
        boundaryName: input.name,
        boundaryOsmId: input.osmId,
        boundaryBounds: padded,
        boundaryAreaSqMi: areaSqMi,
        autoSize: true,
        hiderStart: { lat: input.lat, lng: input.lng },
        seekerStart: { lat: input.lat, lng: input.lng },
      }));
      setFitKey(`city:${input.osmId}:${input.extraOsmIds?.length ?? 0}:${Date.now()}`);
      setCityLoading(false);
      setCityLoadingName(null);
      setReloadTick((t) => t + 1);
    } catch (err) {
      if (ctrl.signal.aborted || seq !== citySeqRef.current) return;
      const msg = err instanceof Error ? err.message : "Couldn't load the city boundary.";
      setCityLoading(false);
      setCityLoadingName(null);
      pushToast("error", `Couldn't load ${input.name}'s boundary`, `${msg} Keeping the current board.`);
      // Reload/restore stations for whatever board is currently in config.
      setReloadTick((t) => t + 1);
    } finally {
      if (cityAbortRef.current === ctrl) cityAbortRef.current = null;
    }
  }

  function choosePreset(p: PlacePreset) {
    setQuery("");
    setResults([]);
    cancelCityFetch();
    cancelStationSearch();
    setCityChoice(cityInputFromPreset(p));
    // Presets drop a circle around the city by default; the "Use city boundary" button
    // in the board summary switches to the city's full OSM boundary.
    setCfg((c) => {
      const radiusKm = SIZE_META[c.size].defaultRadiusKm;
      return {
        ...clearCityFields(c),
        center: { lat: p.lat, lng: p.lng, label: p.fullLabel },
        radiusKm,
        seekerStart: { lat: p.lat, lng: p.lng },
        hiderStart: { lat: p.lat, lng: p.lng },
      };
    });
    setPickTarget(null);
    setFitKey(`preset:${p.id}:${Date.now()}`);
    // Restart the station lookup even if this preset's circle was already selected.
    setReloadTick((t) => t + 1);
  }

  function chooseSearchResult(r: GeocodeResult) {
    setQuery("");
    setResults([]);
    if (r.isCityBoundary && r.osmId) {
      void loadCity({ osmId: r.osmId, name: r.name || r.label.split(",")[0], fullLabel: r.label, lat: r.lat, lng: r.lng });
    } else {
      setLocation({ lat: r.lat, lng: r.lng, label: r.label });
    }
  }

  // Stop any in-flight lookups if SetupScreen unmounts.
  useEffect(
    () => () => {
      cityAbortRef.current?.abort();
      stationsAbortRef.current?.abort();
    },
    [],
  );



  // Load transit stations whenever the board (city boundary or circle) changes.
  // Changing city/board aborts the previous Overpass request instead of leaving it running.
  useEffect(() => {
    const seq = ++loadSeq.current;
    stationsAbortRef.current?.abort();
    const ctrl = new AbortController();
    stationsAbortRef.current = ctrl;
    setStationsStatus("loading");
    setStationsError(null);
    setAllStations([]);
    const force = forceNextLoadRef.current;
    forceNextLoadRef.current = false;
    const center = cfg.center;
    const radiusKm = cfg.radiusKm;
    const circleB = boundsFor(center, radiusKm);
    const cityBoundary = cfg.boundary?.length ? cfg.boundary : undefined;
    const polygonBounds = cityBoundary ? cfg.boundaryBounds ?? padBounds(boundaryBounds(cityBoundary), 0.035) : undefined;
    const timer = setTimeout(async () => {
      try {
        const res = cityBoundary && polygonBounds
          ? await fetchTransitStationsInBoundary(cityBoundary, polygonBounds, center, force, ctrl.signal)
          : await fetchTransitStations(center, radiusKm, circleB, force, ctrl.signal);
        if (ctrl.signal.aborted || seq !== loadSeq.current) return;
        const list = res.stations;
        setAllStations(list);
        setStationsTruncated(res.truncated);
        setStationsStatus("ready");
        setCfg((c) => {
          const cKey = `${c.center.lat.toFixed(5)},${c.center.lng.toFixed(5)}`;
          const centerChanged = lastCenterKeyRef.current !== cKey;
          lastCenterKeyRef.current = cKey;
          const inside = c.boundary?.length ? pointInBoundary(c.boundary, c.seekerStart) : inCircle(c.center, c.radiusKm, c.seekerStart);
          const seekerStart = centerChanged || !inside ? { lat: c.center.lat, lng: c.center.lng } : c.seekerStart;
          return { ...c, seekerStart };
        });
      } catch (err) {
        if (ctrl.signal.aborted || seq !== loadSeq.current) return;
        setAllStations([]);
        setStationsStatus("error");
        setStationsError(err instanceof Error ? err.message : "Couldn't load transit stations from OpenStreetMap.");
      }
    }, 420);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
      if (stationsAbortRef.current === ctrl) stationsAbortRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stationsKey, reloadTick]);

  // City boards pick their game size automatically from boundary area + station count.
  // Wait until the station lookup settles so a temporary count of 0 never picks the size or
  // triggers "not enough stations" warnings while the board is still loading.
  useEffect(() => {
    if (stationsStatus === "loading") return;
    if (autoInfo && autoMismatch) {
      setCfg((c) => ({ ...c, size: autoInfo.size, autoSize: true }));
    }
  }, [autoInfo, autoMismatch, stationsStatus]);

  // When stations or enabled transit types change, make sure the hider sits on a station that is actually in play.
  useEffect(() => {
    if (stationsStatus !== "ready" || !stations.length) return;
    setCfg((c) => {
      const existing = stations.find((s) => haversineMeters(s, c.hiderStart) <= 15);
      if (existing) return c;
      const pick = stations[Math.floor(Math.random() * stations.length)];
      return { ...c, hiderStart: { lat: pick.lat, lng: pick.lng } };
    });
  }, [stations, stationsStatus]);

  function retryStations() {
    forceNextLoadRef.current = true;
    setReloadTick((t) => t + 1);
  }

  async function useMyLocation(target: "center" | "seeker" | "hider") {
    if (!navigator.geolocation) {
      pushToast("error", "Location unavailable", "This browser doesn't support geolocation. Search for a place or click the map instead.");
      return;
    }
    if (target === "hider" && !stations.length) {
      pushToast("error", "Stations still loading", "Wait for the transit stations to finish loading, or pick one on the map.");
      return;
    }
    setLocating(target);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        try {
          if (target === "center") {
            const label = (await reverseGeocode(p)) || `My location (${formatCoord(p)})`;
            setLocation({ ...p, label });
            pushToast("success", "Board centred on you", label);
          } else {
            if (!inPlayArea(p)) {
              pushToast("error", "You're outside the board", cityMode ? "Move or enlarge the playing area first, or pick inside the city boundary." : "Move or enlarge the circle first, or pick a spot inside it on the map.");
            } else if (target === "seeker") {
              update({ seekerStart: p });
              pushToast("success", "Seeker start set to your location");
            } else {
              const st = nearestStation(stations, p);
              if (!st) {
                pushToast("error", "No station available");
              } else {
                update({ hiderStart: { lat: st.lat, lng: st.lng } });
                const away = haversineMeters(st, p);
                pushToast("success", `Hideout snapped to ${st.name}`, away > 30 ? `${Math.round(away)} m from your location.` : "You're right at the station.");
              }
            }
          }
        } finally {
          setLocating(null);
        }
      },
      (err) => {
        setLocating(null);
        pushToast(
          "error",
          "Couldn't get your location",
          err.code === 1
            ? "Permission was denied. You can still search, pick stations on the map, or use the presets."
            : "No location fix. Search for a place or click the map instead.",
        );
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 },
    );
  }

  // Place search (debounced)
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      setSearchErr(null);
      setSearching(false);
      return;
    }
    const seq = ++searchSeq.current;
    setSearching(true);
    setSearchErr(null);
    const timer = setTimeout(async () => {
      try {
        const res = await searchPlaces(q);
        if (seq !== searchSeq.current) return;
        setResults(res);
      } catch {
        if (seq !== searchSeq.current) return;
        setSearchErr("Place search is unavailable. Try a preset or click the map.");
        setResults([]);
      } finally {
        if (seq === searchSeq.current) setSearching(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  const handleMapClick = useCallback(
    (p: LatLng) => {
      if (pickTarget === "center" || (pickTarget === null && !cityMode)) {
        const provisional = `Pinned spot · ${p.lat.toFixed(3)}, ${p.lng.toFixed(3)}`;
        setLocation({ ...p, label: provisional });
        reverseGeocode(p).then((label) => {
          if (label)
            setCfg((c) =>
              Math.abs(c.center.lat - p.lat) < 1e-6 && Math.abs(c.center.lng - p.lng) < 1e-6 ? { ...c, center: { ...c.center, label } } : c,
            );
        });
        return;
      }
      if (pickTarget === null) return; // city boundary mode: a stray map click should not replace the city
      if (!inPlayArea(p)) {
        pushToast("error", cityMode ? "Pick inside the city boundary" : "Pick inside the circle", cityMode ? "That spot is outside the selected city's boundary." : "That spot is outside the circular board.");
        return;
      }
      if (pickTarget === "seeker") {
        update({ seekerStart: p });
      } else {
        const st = nearestStation(stations, p);
        if (!st) {
          pushToast("error", "No stations loaded yet", "Wait for the transit stations to finish loading.");
          return;
        }
        update({ hiderStart: { lat: st.lat, lng: st.lng } });
      }
      setPickTarget(null);
    },
    [pickTarget, cityMode, cfg, stations, pushToast],
  );

  const handleDrag = useCallback(
    (target: "seeker" | "hider", p: LatLng): LatLng | null => {
      if (target === "seeker") {
        if (!inPlayArea(p)) {
          pushToast("error", cityMode ? "Stay inside the city boundary" : "Stay inside the circle", cityMode ? "The seekers' start has to be inside the city boundary." : "The seekers' start has to be inside the circular board.");
          return null;
        }
        update({ seekerStart: p });
        setPickTarget(null);
        return p;
      }
      const st = nearestStation(stations, p);
      if (!st) {
        pushToast("error", "No stations available", "Wait for transit stations to finish loading.");
        return null;
      }
      const snapped = { lat: st.lat, lng: st.lng };
      update({ hiderStart: snapped });
      setPickTarget(null);
      return snapped;
    },
    [cityMode, cfg, stations, pushToast],
  );

  function randomStationHideout() {
    if (!stations.length) return;
    const others = stations.length > 1 && hiderStation ? stations.filter((s) => s.id !== hiderStation.id) : stations;
    const pick = others[Math.floor(Math.random() * others.length)];
    update({ hiderStart: { lat: pick.lat, lng: pick.lng } });
  }

  function startGame() {
    if (!canStart || !hiderStation) {
      if (stationsStatus === "error") pushToast("error", "Transit stations unavailable", "Retry loading the stations before starting.");
      else if (stationsStatus === "loading") pushToast("info", "Still finding stations", "Give the map data a moment to load.");
      else if (!allStations.length)
        pushToast(
          "error",
          cityMode ? "No transit stations inside the city boundary" : "No transit stations inside the circle",
          cityMode ? "Pick another city, switch to a circular board, or retry loading." : "Move or enlarge the circle so it contains a station.",
        );
      else if (!stations.length)
        pushToast(
          "error",
          "No stations of the selected transit types",
          cityMode ? "Turn on more transit types above." : "Turn on more transit types above, or enlarge the circle.",
        );
      else if (!seekerInside)
        pushToast(
          "error",
          cityMode ? "Seekers start outside the city boundary" : "Seekers start outside the circle",
          cityMode ? "Place the seekers inside the selected city's boundary." : "Place the seekers inside the circular board.",
        );
      else pushToast("error", "Pick a valid hideout station");
      return;
    }
    const playMode = cfg.playMode ?? "sandbox";
    // A newly started round gets a fresh lobby session (reloads/phone sleep resume the old one).
    clearLobbySession();
    newGame(
      {
        ...cfg,
        playMode,
        playRole: playMode === "play" || playMode === "try" ? cfg.playRole ?? "seeker" : undefined,
        hiderStart: { lat: hiderStation.lat, lng: hiderStation.lng },
        hiderName: cfg.hiderName.trim() || "Hider",
        seekerName: cfg.seekerName.trim() || "Seekers",
      },
      playMode === "try" ? true : playMode === "play" ? false : autoAnswer,
      stations,
    );
  }

  const radiusDisplay = cfg.units === "metric" ? `${cfg.radiusKm < 10 ? cfg.radiusKm.toFixed(1) : Math.round(cfg.radiusKm)} km` : `${(cfg.radiusKm * 0.621371).toFixed(cfg.radiusKm < 10 ? 1 : 0)} mi`;
  const modeMeta = MODE_META[cfg.mode];
  const sizeMeta = SIZE_META[cfg.size];
  const playMode = cfg.playMode ?? "play";
  const twoDeviceMode = playMode === "play" || playMode === "try";
  const radiusSlider = Math.round((Math.log(cfg.radiusKm / 0.5) / Math.log(240)) * 1000);

  return (
    <div className="setup-shell">
      <header className="landing-header">
        <Logo />
        <div className="landing-header-right">
          <span className="live-dot" /> Fan-made companion
          <a className="header-link" href="#how-it-works">
            How it works
          </a>
        </div>
      </header>

      <div className="setup-grid">
        <main className="setup-panel">
          <div className="hero-block">
            <div className="eyebrow">
              <span className="eyebrow-tag">Hide + Seek</span>
              <span>Board Chop · Standard &amp; Expert Mode</span>
            </div>
            <h1>
              Ask questions.
              <br />
              Watch the map <span className="marker-underline">chop</span> itself.
            </h1>
            <p className="hero-sub">
              A real-time Hide + Seek game board built around real transit stations. Ask from where you are, the app works out the truthful answer from the
              hider&apos;s station, cuts away every impossible hiding zone, redraws the remaining area organically, and deals the hider&apos;s cards.
            </p>
          </div>

          <section className="setup-section">
            <div className="section-head">
              <span className="step-num">01</span>
              <div>
                <h2>Choose how to play</h2>
              </div>
            </div>
            <div className="playmode-grid">
              {(["play", "try", "sandbox"] as PlayMode[]).map((pm) => {
                const active = (cfg.playMode ?? "play") === pm;
                return (
                  <button
                    type="button"
                    key={pm}
                    className={`playmode-card ${pm} ${active ? "selected" : ""}`}
                    onClick={() => update({ playMode: pm })}
                    aria-pressed={active}
                  >
                    <span className="mode-radio">{active && <Check size={13} strokeWidth={3.5} />}</span>
                    <span className="mode-name">{PLAY_MODE_NAMES[pm]}</span>
                  </button>
                );
              })}
            </div>
            {twoDeviceMode && (
              <div className="play-role-picker">
                <div>
                  <strong>This device plays as</strong>
                  <p>
                    {playMode === "try"
                      ? "Try is still a two-person game: each player gets their own device and fixed side. The hider sets their hideout and presses Start the game; auto-answers are prepared on the hider's device, where they confirm (or spend a Veto / Randomize card for +10 min) before drawing cards."
                      : "Each side only gets its own screen — no role switching and no instant answers. Start the round to open a lobby, then the other player joins with the lobby code from their own browser or device."}
                  </p>
                </div>
                <div className="units-toggle role" role="group" aria-label="Your role in Play mode">
                  {(["seeker", "hider"] as Role[]).map((r) => (
                    <button
                      type="button"
                      key={r}
                      className={(cfg.playRole ?? "seeker") === r ? "active" : ""}
                      onClick={() => update({ playRole: r })}
                    >
                      {r === "seeker" ? "Seeker" : "Hider"}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {twoDeviceMode && (
              <div className="lobby-join">
                <div>
                  <strong>Join a friend&apos;s {playMode === "try" ? "Try" : "Play"} lobby</strong>
                  <p>
                    The host starts a {playMode === "try" ? "Try" : "Play"} round and shares the 5-character lobby code (or invite link). You join on your own
                    browser/device as the <em>other</em> role and the game syncs automatically.
                  </p>
                </div>
                <div className="lobby-join-row">
                  <input
                    type="text"
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8))}
                    placeholder="CODE"
                    aria-label="Lobby code"
                    maxLength={8}
                  />
                  <button
                    type="button"
                    className="btn dark"
                    disabled={joinCode.trim().length < 4 || lobby.status === "joining"}
                    onClick={() => joinLobby(joinCode)}
                  >
                    {lobby.status === "joining" && lobby.mode === "guest" ? "Connecting…" : "Join lobby"}
                  </button>
                </div>
                {lobby.mode === "guest" && lobby.status === "error" && lobby.error && <div className="inline-warn">{lobby.error}</div>}
              </div>
            )}
            {(cfg.playMode ?? "play") === "try" && (
              <div className="mode-note try">
                <Info size={14} />
                <span>
                  Try mode: auto-answers are always prepared on the hider&apos;s device. The hider confirms one to add <strong>+10 min</strong> (Small/Medium) or{" "}
                  <strong>+20 min</strong> (Large) to the clock, or plays a Veto / Randomize card from hand (<strong>+10 min</strong> each). Every time you move the
                  seekers you add the real travel time (use the Google Maps link or enter it yourself).
                </span>
              </div>
            )}
          </section>

          <section className="setup-section">
            <div className="section-head">
              <span className="step-num">02</span>
              <div>
                <h2>Choose the ruleset</h2>
                <p>Two ways to play. Same board, very different pressure.</p>
              </div>
            </div>
            <div className="mode-grid">
              {(["standard", "expert"] as Mode[]).map((m) => {
                const meta = MODE_META[m];
                const active = cfg.mode === m;
                return (
                  <button
                    type="button"
                    key={m}
                    className={`mode-card ${m} ${active ? "selected" : ""}`}
                    onClick={() => update({ mode: m })}
                    aria-pressed={active}
                  >
                    {m === "expert" && <span className="sticker">NEW · S20</span>}
                    <span className="mode-radio">{active && <Check size={13} strokeWidth={3.5} />}</span>
                    <span className="mode-kicker">{meta.kicker}</span>
                    <span className="mode-name">{meta.name}</span>
                    <span className="mode-blurb">{meta.blurb}</span>
                    <span className="mode-points">
                      {m === "standard" ? (
                        <>
                          <em>6 categories</em>
                          <em>Classic hider deck</em>
                          <em>Fixed rewards</em>
                        </>
                      ) : (
                        <>
                          <em>No Measuring / Tentacles</em>
                          <em>Wrong guesses pay double</em>
                          <em>Weather + starting Veto</em>
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="setup-section">
            <div className="section-head">
              <span className="step-num">03</span>
              <div>
                <h2>Pick the playing area</h2>
                <p>Boards are circular by default — pick a city preset or search any point to drop a circle. Use the <strong>Use city boundary</strong> button to play across the whole city boundary instead (size auto-selected).</p>
              </div>
            </div>

            <div className="search-row">
              <div className="search-box">
                <Search size={17} />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search a city, neighborhood or landmark…"
                  aria-label="Search for a board location"
                />
                {searching && <LoaderCircle size={16} className="spin" />}
                {query && !searching && (
                  <button type="button" className="clear-search" onClick={() => setQuery("")} aria-label="Clear search">
                    ×
                  </button>
                )}
              </div>
              <button type="button" className="btn ghost gps-btn" onClick={() => useMyLocation("center")} disabled={locating !== null}>
                {locating === "center" ? <LoaderCircle size={16} className="spin" /> : <Navigation size={16} />}
                Use my location
              </button>
            </div>

            {results.length > 0 && (
              <div className="search-results">
                {results.map((r, i) => (
                  <button type="button" key={`${r.lat}-${r.lng}-${i}`} onClick={() => chooseSearchResult(r)}>
                    <MapPin size={15} />
                    <span>{r.label}</span>
                    <span className={`result-tag ${r.isCityBoundary ? "city" : "point"}`}>
                      {r.isCityBoundary ? (r.boundaryKind === "region" ? "Region boundary" : "City boundary") : "Drop circle"}
                    </span>
                    <ChevronRight size={15} />
                  </button>
                ))}
              </div>
            )}
            {searchErr && <div className="inline-warn">{searchErr}</div>}

            <div className="preset-row">
              {PLACE_PRESETS.map((p) => (
                <button
                  type="button"
                  key={p.id}
                  className={`preset-chip ${presetMatch?.id === p.id ? "active" : ""}`}
                  onClick={() => choosePreset(p)}
                >
                  <span>{p.emoji}</span>
                  {p.label}
                </button>
              ))}
            </div>

            <div className="board-summary">
              <div className="board-pin">
                <MapPin size={17} />
              </div>
              <div className="board-summary-text">
                <strong>
                  {cfg.center.label}
                  {cityMode && <span className="board-mode-tag">City boundary</span>}
                </strong>
                <span>
                  {formatCoord(cfg.center)} · {cityMode ? `${Math.round(cfg.boundaryAreaSqMi ?? 0).toLocaleString()} sq mi` : `${radiusDisplay} radius`}
                </span>
              </div>
              <div className="board-actions">
                {cityMode ? (
                  <button type="button" className="chip-btn" onClick={switchToCircle} title="Switch from the city boundary to a circular board">
                    <Crosshair size={14} /> Use circle instead
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className={`chip-btn ${pickTarget === "center" ? "active" : ""}`}
                      onClick={() => setPickTarget(pickTarget === "center" ? null : "center")}
                    >
                      <Crosshair size={14} /> Pick on map
                    </button>
                    {cityChoice && (
                      <button
                        type="button"
                        className="chip-btn city-boundary-btn"
                        onClick={() => void loadCity(cityChoice)}
                        title={`Switch to ${cityChoice.name}'s full OpenStreetMap city boundary`}
                      >
                        <MapPin size={14} /> Use city boundary
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="size-grid">
              {(["small", "medium", "large"] as GameSize[]).map((sz) => {
                const meta = SIZE_META[sz];
                const active = cfg.size === sz;
                return (
                  <button
                    type="button"
                    key={sz}
                    className={`size-card ${active ? "selected" : ""} ${cityMode ? "locked" : ""}`}
                    onClick={() => chooseSize(sz)}
                    aria-pressed={active}
                    disabled={cityMode}
                    title={cityMode ? "Size is selected automatically from the city boundary area and transit station count" : undefined}
                  >
                    <span className="size-top">
                      <strong>{meta.name}</strong>
                      {active && (cityMode ? <span className="auto-chip">AUTO</span> : <Check size={14} strokeWidth={3} />)}
                    </span>
                    <span className="size-desc">{meta.blurb}</span>
                    <span className="size-meta">
                      {meta.hidingMinutes} min hide · {meta.scale}
                    </span>
                  </button>
                );
              })}
            </div>

            {cityMode && autoInfo && (
              <div className="size-auto-banner">
                <span className="size-auto-tag">AUTO SIZE</span>
                <div>
                  <strong>
                    {stationsStatus === "loading"
                      ? "Calculating auto size from the city boundary…"
                      : `${SIZE_META[autoInfo.size].name} selected from the city boundary`}
                  </strong>
                  <span>
                    {stationsStatus === "loading"
                      ? `Area ${Math.round(autoInfo.areaSqMi).toLocaleString()} sq mi · counting stations inside the boundary…`
                      : stationsStatus === "error"
                        ? `Area ${Math.round(autoInfo.areaSqMi).toLocaleString()} sq mi boundary · station count unavailable — retry loading stations.`
                        : `${Math.round(autoInfo.areaSqMi).toLocaleString()} sq mi boundary · ${autoInfo.stationCount} transit station${autoInfo.stationCount === 1 ? "" : "s"} in play. Rulebook guidance: Small 30–100 stations & 10–100 sq mi · Medium 100–500 & 100–1,000 · Large 500+ & 1,000+. Size takes the higher of the area and station bands.`}
                  </span>
                  {stationsStatus === "ready" &&
                    autoInfo.notes.map((note) => (
                      <span className="size-auto-note" key={note}>
                        <AlertTriangle size={12} /> {note}
                      </span>
                    ))}
                </div>
              </div>
            )}

            {!cityMode ? (
              <>
                <div className="radius-row">
                  <div className="radius-label">
                    <span>Board radius</span>
                    <strong>{radiusDisplay}</strong>
                  </div>
                  <div className="radius-slider-wrap">
                    <input
                      type="range"
                      min={0}
                      max={1000}
                      value={radiusSlider}
                      onChange={(e) => changeRadius(0.5 * Math.pow(240, Number(e.target.value) / 1000))}
                      aria-label="Board radius"
                    />
                    <div className="radius-ticks">
                      <span>0.5 km</span>
                      <span>120 km</span>
                    </div>
                  </div>
                  <div className="units-toggle" role="group" aria-label="Distance units">
                    {(["imperial", "metric"] as Units[]).map((u) => (
                      <button type="button" key={u} className={cfg.units === u ? "active" : ""} onClick={() => update({ units: u })}>
                        {u === "imperial" ? "Miles" : "Km"}
                      </button>
                    ))}
                  </div>
                </div>
                <p className="field-note">
                  The playable board is a circle with this radius, {formatCoord({ lat: bounds.north, lng: bounds.west })} to{" "}
                  {formatCoord({ lat: bounds.south, lng: bounds.east })}. Only transit stations inside the circle can be hiding locations. Each station carries a{" "}
                  {sizeMeta.zoneRadiusM >= 800 ? "½ mile (800 m)" : "¼ mile (400 m)"} hiding zone around it. Click <strong>Use city boundary</strong> to play across the whole
                  city boundary instead.
                </p>
              </>
            ) : (
              <p className="field-note">
                The playable board is the OpenStreetMap boundary of <strong>{cfg.boundaryName ?? cfg.center.label}</strong> ({Math.round(cfg.boundaryAreaSqMi ?? 0).toLocaleString()} sq mi).
                Every hiding station must lie inside this boundary, and questions only see stations inside it. Size is chosen automatically from the boundary area and the
                number of stations of the transit types you selected. Pick another city or search result to change the playing area.
              </p>
            )}

            <div className="transit-filter">
              <div className="transit-filter-head">
                <div>
                  <strong>Transit types in play</strong>
                  <span>Choose which kinds of transit can be hiding locations. Click a type to toggle it on or off.</span>
                </div>
                <em>
                  {activeTypes.length} of {TRANSIT_FILTERS.length} on
                </em>
              </div>
              <div className="transit-type-grid" role="group" aria-label="Transit types in play">
                {TRANSIT_FILTERS.map((f) => {
                  const active = activeTypes.includes(f.key);
                  const count = typeCounts[f.key] ?? 0;
                  const onlyOne = active && activeTypes.length === 1;
                  return (
                    <button
                      type="button"
                      key={f.key}
                      className={`transit-type-chip ${active ? "active" : ""} ${count === 0 && stationsStatus !== "loading" ? "zero" : ""} ${active && count === 0 && stationsStatus !== "loading" ? "no-hits" : ""}`}
                      aria-pressed={active}
                      disabled={onlyOne}
                      title={`${f.blurb}${onlyOne ? " — at least one transit type must stay selected" : ""}`}
                      onClick={() => toggleTransitType(f.key)}
                    >
                      <span className="tt-icon">{f.emoji}</span>
                      <span className="tt-text">
                        <strong>{f.label}</strong>
                        <span>{stationsStatus === "loading" ? "…" : stationsStatus === "error" ? "—" : `${count} station${count === 1 ? "" : "s"}`}</span>
                      </span>
                      <span className="tt-check">{active && <Check size={13} strokeWidth={3.5} />}</span>
                    </button>
                  );
                })}
              </div>
              <p className="transit-filter-note">
                Trains = railway stations &amp; halts · Metro = subway stations · Trams = light-rail / express tram stations (street tram stops are used only
                where no express network is mapped) · Buses = bus stations &amp; bus stops · Ferries = ferry terminals · Aerial &amp; other = cable cars, aerial
                tramways and other transit stations.
              </p>
            </div>

            <div className={`station-status ${stationsStatus} ${stationsStatus === "ready" && !stations.length ? "empty" : ""}`}>
              {stationsStatus === "loading" && (
                <>
                  <LoaderCircle size={16} className="spin" />
                  <div>
                    <strong>
                      {cityLoading
                        ? `Loading ${cityLoadingName ?? cfg.center.label.split(",")[0]} city boundary…`
                        : cityMode
                          ? `Finding transit stations inside ${cfg.boundaryName ?? "the city"}…`
                          : "Finding transit stations inside the circle…"}
                    </strong>
                    <span>
                      {cityLoading
                        ? "Fetching the administrative boundary from OpenStreetMap, then auto-selecting the game size."
                        : "Rail, metro, tram, bus and ferry stations from OpenStreetMap."}
                    </span>
                  </div>
                </>
              )}
              {stationsStatus === "ready" && stations.length > 0 && (
                <>
                  <span className="station-status-emoji">🚉</span>
                  <div>
                    <strong>
                      {stations.length} transit station{stations.length === 1 ? "" : "s"} in play
                    </strong>
                    <span>
                      {allStations.length !== stations.length ? `Filtered from ${allStations.length} stations ${cityMode ? "inside the city boundary" : "in the circle"}. ` : ""}
                      Possible hiding locations are the stations themselves. {stationsTruncated ? "Bus stops are capped nearest the centre — rail, metro, tram and ferry stations are always kept in full." : "Yellow dots on the map are stations."}
                    </span>
                  </div>
                </>
              )}
              {stationsStatus === "ready" && stations.length === 0 && allStations.length === 0 && (
                <>
                  <AlertTriangle size={16} />
                  <div>
                    <strong>{cityMode ? `No transit stations inside ${cfg.boundaryName ?? "this city"}` : "No transit stations inside this circle"}</strong>
                    <span>
                      {cityMode
                        ? "This boundary has no rail, metro, tram, ferry or bus stations mapped in OpenStreetMap. Try a larger city or switch to a circular board."
                        : "Enlarge the radius or move the circle over a town or city with rail, metro, tram, ferry or bus stations."}
                    </span>
                  </div>
                </>
              )}
              {stationsStatus === "ready" && stations.length === 0 && allStations.length > 0 && (
                <>
                  <AlertTriangle size={16} />
                  <div>
                    <strong>No stations of the selected transit types</strong>
                    <span>
                      {cityMode ? "This city boundary" : "This circle"} has {allStations.length} station{allStations.length === 1 ? "" : "s"}, but none are{" "}
                      {activeTypes.map((k) => TRANSIT_FILTERS.find((f) => f.key === k)?.label ?? k).join(" / ")}. Turn on more transit types above
                      {cityMode ? "." : " or enlarge the circle."}
                    </span>
                  </div>
                </>
              )}
              {stationsStatus === "error" && (
                <>
                  <AlertTriangle size={16} />
                  <div>
                    <strong>Couldn&apos;t load transit stations</strong>
                    <span>{stationsError}</span>
                  </div>
                  <button type="button" className="mini-btn" onClick={retryStations}>
                    <RefreshCw size={13} /> Retry
                  </button>
                </>
              )}
            </div>
          </section>

          {playMode === "sandbox" && (
            <section className="setup-section">
              <div className="section-head">
                <span className="step-num">04</span>
                <div>
                  <h2>Place the players</h2>
                  <p>
                    Seekers start anywhere inside the {cityMode ? "city boundary" : "circle"}. The hider&apos;s hideout is a transit station — hand the device over for this
                    bit. In the game, the hider can keep adjusting the hideout until they press <strong>Start the game</strong>, which sets the clock to 0 and locks the station.
                  </p>
                </div>
              </div>

              <div className="people-grid">
                <div className="person-card seeker">
                  <div className="person-head">
                    <span className="person-icon">
                      <Crosshair size={17} />
                    </span>
                    <div>
                      <label htmlFor="seeker-name">Seekers start</label>
                      <input id="seeker-name" value={cfg.seekerName} onChange={(e) => update({ seekerName: e.target.value })} maxLength={24} />
                    </div>
                  </div>
                  <div className="person-coords">{formatCoord(cfg.seekerStart)}</div>
                  {!seekerInside && <div className="inline-warn">Outside the {cityMode ? "city boundary" : "circular board"}</div>}
                  <div className="person-actions">
                    <button type="button" className={`mini-btn ${pickTarget === "seeker" ? "active" : ""}`} onClick={() => setPickTarget(pickTarget === "seeker" ? null : "seeker")}>
                      <Target size={13} /> {cityMode ? "Pick inside boundary" : "Pick inside circle"}
                    </button>
                    <button type="button" className="mini-btn" onClick={() => useMyLocation("seeker")} disabled={locating !== null}>
                      {locating === "seeker" ? <LoaderCircle size={13} className="spin" /> : <Navigation size={13} />} My location
                    </button>
                  </div>
                </div>

                <div className="person-card hider">
                  <div className="person-head">
                    <span className="person-icon">🫣</span>
                    <div>
                      <label htmlFor="hider-name">Hider hideout · station</label>
                      <input id="hider-name" value={cfg.hiderName} onChange={(e) => update({ hiderName: e.target.value })} maxLength={24} />
                    </div>
                  </div>
                  <div className="hider-station-line">
                    {stationsStatus === "loading" ? (
                      <>
                        <LoaderCircle size={13} className="spin" /> {cityLoading ? "Loading city boundary…" : "Finding stations…"}
                      </>
                    ) : hiderStation && stationsReady ? (
                      <>
                        <span>{stationEmoji(hiderStation.kind)}</span>
                        <strong>{hiderStation.name}</strong>
                      </>
                    ) : (
                      "No station selected"
                    )}
                  </div>
                  <div className="person-coords">{formatCoord(hiderAligned ? cfg.hiderStart : hiderStation ?? cfg.hiderStart)}</div>
                  <div className="person-actions">
                    <button
                      type="button"
                      className={`mini-btn ${pickTarget === "hider" ? "active" : ""}`}
                      onClick={() => setPickTarget(pickTarget === "hider" ? null : "hider")}
                      disabled={!stationsReady}
                    >
                      <Target size={13} /> Pick station
                    </button>
                    <button type="button" className="mini-btn" onClick={() => useMyLocation("hider")} disabled={locating !== null || !stationsReady}>
                      {locating === "hider" ? <LoaderCircle size={13} className="spin" /> : <Navigation size={13} />} My location
                    </button>
                    <button type="button" className="mini-btn icon-only" title="Random station" onClick={randomStationHideout} disabled={!stationsReady}>
                      <Dices size={14} />
                    </button>
                  </div>
                </div>
              </div>

              {playMode === "sandbox" ? (
                <label className="answer-mode">
                  <input type="checkbox" checked={autoAnswer} onChange={(e) => setAutoAnswer(e.target.checked)} />
                  <span className="switch-ui" aria-hidden="true" />
                  <span>
                    <strong>Instant answers</strong>
                    <em>Best for solo play: questions auto-answer from the hider&apos;s station, cut the playable area and deal cards straight away. Turn off for pass-and-play with Veto / Randomize.</em>
                  </span>
                </label>
              ) : (
                <div className="answer-mode locked">
                  <span className="switch-ui" aria-hidden="true" />
                  <span>
                    <strong>Instant answers: {playMode === "try" ? "always on" : "off"}</strong>
                    <em>
                      {playMode === "try"
                        ? "Try mode prepares each auto-answer on the hider's own device from the synced hideout. The hider confirms it (adding the answer-time penalty to the clock) or spends a Veto / Randomize card from hand (+10 min each) before picking reward cards."
                        : "In Play mode the seekers ask and wait; the hider gets the question on their own device, confirms the suggested answer, then draws cards."}
                    </em>
                  </span>
                </div>
              )}
            </section>
          )}

          <div className="start-cta">
            <button type="button" className="btn primary big" onClick={startGame} disabled={!canStart}>
              {stationsStatus === "loading" ? (
                <>
                  <LoaderCircle size={18} className="spin" /> {cityMode || cityLoading ? "Loading city & stations…" : "Finding stations…"}
                </>
              ) : (
                <>
                  Start {modeMeta.name} round <ArrowRight size={19} />
                </>
              )}
            </button>
            <div className="cta-meta">
              <span>
                <Zap size={14} /> {sizeMeta.name} {cityMode ? "city boundary · auto" : "circle"}
              </span>
              <span>
                <Users size={14} /> {cfg.seekerName || "Seekers"} vs {cfg.hiderName || "Hider"}
              </span>
              <span>
                🚉 {stationsReady ? `${stations.length} stations` : "— stations"}
              </span>
              <span>
                <Sparkles size={14} /> {deckSummary.total}-card {cfg.mode === "expert" ? "Expert" : "hider"} deck
              </span>
              <span className="cta-build">Build {shortBuildId()}</span>
            </div>
          </div>

          <section className="how-section" id="how-it-works">
            <h2>How a question works</h2>
            <div className="how-grid">
              <div className="how-card">
                <span className="how-ico coral">📡</span>
                <strong>1 · Ask from where you are</strong>
                <p>The seekers&apos; marker is their real position. Pick a question — Radar, Thermometer, Matching, Weather and more.</p>
              </div>
              <div className="how-card">
                <span className="how-ico lime">✂️</span>
                <strong>2 · The area cuts away</strong>
                <p>The app checks the hider&apos;s true station, gives the honest answer and cuts away every station zone that can&apos;t match it. The remaining playable area is redrawn organically.</p>
              </div>
              <div className="how-card">
                <span className="how-ico sky">🃏</span>
                <strong>3 · The hider draws cards</strong>
                <p>Yes answers pay less in Expert Mode. No answers pay double. The hider picks cards to keep (or keeps none!), then plays Curses and power-ups.</p>
              </div>
            </div>
            <p className="fine-print">
              <Info size={13} /> Fan-made, unofficial companion for Jet Lag: The Game&apos;s Hide + Seek. Not affiliated with Jet Lag, Nebula or Wendover
              Productions. Map data © OpenStreetMap contributors, geocoding by Photon, live weather by Open-Meteo. Transit stations, administrative divisions,
              countries and major place categories are solved automatically from OpenStreetMap. Photos and the remaining non-administrative field categories
              (e.g. coastline, landmass, ecoregion) rely on the hider&apos;s on-the-ground answer. Expert Mode deck uses the published Expert rules with a
              community-reconstructed 50-card list.
            </p>
          </section>

          {sortedBoard.length > 0 && (
            <section className="setup-section leaderboard-section">
              <div className="section-head">
                <span className="step-num trophy">
                  <Trophy size={15} />
                </span>
                <div>
                  <h2>Hall of hiding</h2>
                  <p>Every finished round is saved on this device. Longest single hide wins.</p>
                </div>
              </div>
              <div className="leaderboard">
                {sortedBoard.slice(0, 8).map((r, i) => (
                  <div className={`leader-row ${i === 0 ? "top" : ""}`} key={r.id}>
                    <span className="leader-rank">{i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : `#${i + 1}`}</span>
                    <div className="leader-name">
                      <strong>{r.hiderName}</strong>
                      <span>
                        {r.mode === "expert" ? "Expert" : "Standard"} · {SIZE_META[r.size].name} · {r.placeLabel.split(",")[0]}
                      </span>
                    </div>
                    <div className="leader-time">
                      <strong>{formatClock(r.totalSec)}</strong>
                      <span>+{r.curseBonusMin + r.cardBonusMin} min bonus</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </main>

        <aside className="setup-map-panel">
          <SetupMap
            center={cfg.center}
            radiusKm={cfg.radiusKm}
            boundary={cfg.boundary}
            boardBounds={cfg.boundaryBounds}
            boardLabel={cityMode ? `${cfg.boundaryName ?? cfg.center.label.split(",")[0]} boundary · ${Math.round(cfg.boundaryAreaSqMi ?? 0).toLocaleString()} sq mi` : undefined}
            seeker={cfg.seekerStart}
            hider={hiderAligned ? cfg.hiderStart : hiderStation ? { lat: hiderStation.lat, lng: hiderStation.lng } : cfg.hiderStart}
            units={cfg.units}
            stations={stations}
            stationsLoading={stationsStatus === "loading"}
            pickTarget={pickTarget}
            fitKey={fitKey}
            onMapClick={handleMapClick}
            onDrag={handleDrag}
          />
          <div className="map-floating-card">
            <div className="floating-card-top">
              <span className={`mode-badge ${cfg.mode}`}>{cfg.mode === "expert" ? "EXPERT MODE" : "STANDARD"}</span>
              <span className="chip on-map">{sizeMeta.name} game{cityMode && autoInfo ? " · AUTO" : ""}</span>
            </div>
            <strong>
              {cityMode
                ? `${sizeMeta.name} · ${cfg.boundaryName ?? "City"} boundary`
                : `${sizeMeta.name} · ${radiusDisplay} radius`}
            </strong>
            <p>
              {cityMode
                ? `${Math.round(cfg.boundaryAreaSqMi ?? 0).toLocaleString()} sq mi city boundary · ${stations.length} station${stations.length === 1 ? "" : "s"} in play`
                : modeMeta.blurb}
            </p>
            <div className="floating-stats">
              <div>
                <span>Stations</span>
                <strong>{stationsReady ? stations.length : stationsStatus === "loading" ? "…" : "0"}</strong>
              </div>
              <div>
                <span>Hiding zone</span>
                <strong>{sizeMeta.zoneRadiusM >= 800 ? "800 m" : "400 m"}</strong>
              </div>
              <div>
                <span>Deck</span>
                <strong>{deckSummary.total} cards</strong>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
