import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Crosshair,
  Info,
  LoaderCircle,
  MapPin,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { useGame, askBlockReason, bannedCategoriesOf, type MapPreview } from "../store";
import { CATEGORY_META, POI_META, WEATHER_META, adminDivisionPrompt, isAutoComputableKind, ordinal } from "../data/questions";
import { buildPending, type PendingBuildState } from "../lib/pending";
import {
  adminAreaKey,
  adminDivisionFor,
  fetchAdminGeometries,
  fetchPois,
  fetchPointAdmins,
  fetchStationAdmins,
  getWeatherTable,
  type PoiResult,
  type PoiSearchOptions,
} from "../lib/external";
import type { AdminArea, AdminDivisionPreview, PreviewArea, QuestionDef } from "../types";
import { computePreviewAreas } from "../lib/previewAreas";
import type { BoundaryRing } from "../lib/boundary";
import { formatCoord, formatDistanceMeters, haversineMeters } from "../lib/geo";
import { pendingUsesManualInput, rewardPreviewLines } from "../lib/solver";
import AnswerOptions from "./AnswerOptions";

export default function QuestionComposer({ def }: { def: QuestionDef }) {
  const config = useGame((s) => s.config)!;
  const board = useGame((s) => s.board)!;
  const seeker = useGame((s) => s.seeker);
  const lastQuestionAt = useGame((s) => s.lastQuestionAt);
  const history = useGame((s) => s.history);
  const expertAsked = useGame((s) => s.expertAsked);
  const pendingQuestion = useGame((s) => s.pendingQuestion);
  const autoAnswer = useGame((s) => s.autoAnswer);
  const customDistance = useGame((s) => s.customDistance);
  const setCustomDistance = useGame((s) => s.setCustomDistance);
  const selectDef = useGame((s) => s.selectDef);
  const askQuestion = useGame((s) => s.askQuestion);
  const answerPending = useGame((s) => s.answerPending);
  const setRole = useGame((s) => s.setRole);
  const setPickMode = useGame((s) => s.setPickMode);
  const setMapPreview = useGame((s) => s.setMapPreview);
  const pushToast = useGame((s) => s.pushToast);

  const [poiState, setPoiState] = useState<{ loading: boolean; error: string | null; result: PoiResult | null }>({
    loading: false,
    error: null,
    result: null,
  });
  const [weatherState, setWeatherState] = useState<{ loading: boolean; error: string | null }>({ loading: false, error: null });
  const [adminState, setAdminState] = useState<{
    loading: boolean;
    error: string | null;
    seekerAreas: AdminArea[] | null;
    stationAdmins: Array<AdminArea[] | null> | null;
  }>({ loading: false, error: null, seekerAreas: null, stationAdmins: null });
  const [adminGeoState, setAdminGeoState] = useState<{
    loading: boolean;
    error: string | null;
    ringsById: Record<string, BoundaryRing[]> | null;
  }>({ loading: false, error: null, ringsById: null });
  const [adminRetry, setAdminRetry] = useState(0);
  const [answerAreas, setAnswerAreas] = useState<PreviewArea[]>([]);

  const prevAnchor = lastQuestionAt ?? config.seekerStart;
  const traveledM = haversineMeters(seeker, prevAnchor);
  const baseState: PendingBuildState = useMemo(
    () => ({ config, seeker, lastQuestionAt, history, expertAsked }),
    [config, seeker, lastQuestionAt, history, expertAsked],
  );

  const custom = useMemo(() => {
    if (!def.custom) return undefined;
    const raw = Number(customDistance);
    const val = Number.isFinite(raw) && raw > 0 ? raw : 0;
    const unitLabel = config.units === "metric" ? "km" : "mi";
    const meters = val * (config.units === "metric" ? 1000 : 1609.344);
    const pretty = val ? `${Number(val.toFixed(2))} ${unitLabel}` : `? ${unitLabel}`;
    return { meters, label: pretty, valid: val > 0 && val <= 500 };
  }, [def.custom, customDistance, config.units]);

  const pending = useMemo(() => buildPending(def, baseState, custom ? { meters: custom.meters, label: custom.label } : undefined), [def, baseState, custom]);
  const playMode = config.playMode ?? "sandbox";
  const twoDeviceMode = playMode === "play" || playMode === "try";

  // Compute the map region where each possible answer option would be true (e.g. wind
  // speed Higher/Lower/Equal contours, matching Voronoi/polygon regions, buffers).
  useEffect(() => {
    let cancelled = false;
    setAnswerAreas([]);
    if (!isAutoComputableKind(pending.kind, !!pending.params.poiKey)) return;
    computePreviewAreas(pending, { bounds: board.bounds, seeker, stations: board.stations })
      .then((areas) => {
        if (!cancelled) setAnswerAreas(areas);
      })
      .catch(() => {
        if (!cancelled) setAnswerAreas([]);
      });
    return () => {
      cancelled = true;
    };
  }, [pending, board.bounds, board.stations, seeker]);

  const areaColors = useMemo(() => Object.fromEntries(answerAreas.map((a) => [a.option, a.color])), [answerAreas]);

  const adminRank = def.kind === "admin-match" ? def.adminRank ?? 0 : 0;
  const adminSeekerArea = useMemo(
    () => (def.kind === "admin-match" && adminState.seekerAreas ? adminDivisionFor(adminState.seekerAreas, adminRank) : null),
    [def.kind, adminRank, adminState.seekerAreas],
  );
  const adminDivisions = useMemo<AdminArea[]>(() => {
    if (def.kind !== "admin-match" || adminRank === 0 || !adminState.stationAdmins) return [];
    const map = new Map<string, AdminArea>();
    const add = (a: AdminArea | null) => {
      if (!a) return;
      const k = adminAreaKey(a);
      if (!map.has(k)) map.set(k, a);
    };
    add(adminSeekerArea);
    for (const hierarchy of adminState.stationAdmins) add(hierarchy ? adminDivisionFor(hierarchy, adminRank) : null);
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name) || a.level - b.level);
  }, [def.kind, adminRank, adminState.stationAdmins, adminSeekerArea]);

  const adminDataReady =
    def.kind === "admin-match" && !adminState.loading && !adminState.error && adminState.stationAdmins !== null && adminState.seekerAreas !== null;
  const adminGeoBlocked =
    def.kind === "admin-match" && adminRank > 0 && adminDivisions.length > 0 && (adminGeoState.loading || !!adminGeoState.error || adminGeoState.ringsById === null);
  const adminBlocked = def.kind === "admin-match" && (!adminDataReady || adminGeoBlocked);

  const adminPreview = useMemo<MapPreview | null>(() => {
    if (!adminDataReady || adminGeoBlocked || !adminState.stationAdmins || adminState.error || adminGeoState.error) return null;
    if (def.kind !== "admin-match" || adminRank === 0 || !adminDivisions.length) return null;
    const ringsById = adminGeoState.ringsById ?? {};
    const seekerKey = adminAreaKey(adminSeekerArea);
    const sums = new Map<string, { lat: number; lng: number; n: number }>();
    board.stations.forEach((st, i) => {
      const hierarchy = adminState.stationAdmins![i];
      const area = hierarchy ? adminDivisionFor(hierarchy, adminRank) : null;
      if (!area) return;
      const k = adminAreaKey(area);
      const cur = sums.get(k) ?? { lat: 0, lng: 0, n: 0 };
      cur.lat += st.lat;
      cur.lng += st.lng;
      cur.n += 1;
      sums.set(k, cur);
    });
    const divisions: AdminDivisionPreview[] = adminDivisions.map((area) => {
      const k = adminAreaKey(area);
      const s = sums.get(k);
      return {
        id: area.id,
        name: area.name,
        level: area.level,
        isSeeker: k === seekerKey,
        rings: ringsById[area.id] ?? [],
        labelAt: s && s.n ? { lat: s.lat / s.n, lng: s.lng / s.n } : k === seekerKey ? { lat: seeker.lat, lng: seeker.lng } : undefined,
      };
    });
    return { kind: "admin", adminRank, divisions };
  }, [
    adminDataReady,
    adminGeoBlocked,
    adminState.stationAdmins,
    adminState.error,
    adminGeoState.error,
    adminGeoState.ringsById,
    def.kind,
    adminRank,
    adminDivisions,
    adminSeekerArea,
    board.stations,
    seeker.lat,
    seeker.lng,
  ]);

  const adminPromptText = def.kind === "admin-match" && adminDataReady ? adminDivisionPrompt(adminRank, adminSeekerArea) : pending.prompt;

  const distM = pending.params.radiusM ?? pending.params.distanceM ?? 0;
  const isThermo = def.kind === "thermometer";
  const thermometerOk = !isThermo || traveledM + 1 >= distM;
  const thermometerMissing = isThermo ? Math.max(0, distM - traveledM) : 0;

  const blockReason = useGame((s) => askBlockReason(s));
  const bannedKey = useGame((s) => [...bannedCategoriesOf(s)].sort().join(","));
  const banned = bannedKey.length > 0 && bannedKey.split(",").includes(def.category);
  const blocked = def.category === "tentacles" && config.size === "small";
  const manual = pendingUsesManualInput(pending);
  const autoComputable = isAutoComputableKind(pending.kind, !!pending.params.poiKey);

  const needPoi = !!def.poi && (def.kind === "poi-match" || def.kind === "poi-measure" || def.kind === "tentacle");
  const poiSearch = useMemo<PoiSearchOptions | undefined>(() => {
    if (!needPoi) return undefined;
    if (def.kind === "tentacle") {
      const radiusM = pending.params.radiusM ?? 0;
      return radiusM > 0 ? { reach: { center: seeker, radiusM } } : undefined;
    }
    return { points: [seeker] };
  }, [needPoi, def.kind, pending.params.radiusM, seeker]);

  // Load POIs (including nearby features just outside the board)
  useEffect(() => {
    if (!needPoi || !def.poi) {
      setPoiState({ loading: false, error: null, result: null });
      return;
    }
    let cancelled = false;
    setPoiState({ loading: true, error: null, result: null });
    fetchPois(def.poi, board.bounds, false, poiSearch)
      .then((result) => {
        if (!cancelled) setPoiState({ loading: false, error: null, result });
      })
      .catch((err: unknown) => {
        if (!cancelled) setPoiState({ loading: false, error: err instanceof Error ? err.message : "Couldn't load map data.", result: null });
      });
    return () => {
      cancelled = true;
    };
  }, [needPoi, def.poi, board.bounds, poiSearch]);

  const retryPoi = useCallback(() => {
    if (!def.poi) return;
    setPoiState({ loading: true, error: null, result: null });
    fetchPois(def.poi, board.bounds, true, poiSearch)
      .then((result) => setPoiState({ loading: false, error: null, result }))
      .catch((err: unknown) => setPoiState({ loading: false, error: err instanceof Error ? err.message : "Couldn't load map data.", result: null }));
  }, [def.poi, board.bounds, poiSearch]);

  // Preload weather
  useEffect(() => {
    if (def.kind !== "weather") {
      setWeatherState({ loading: false, error: null });
      return;
    }
    let cancelled = false;
    setWeatherState({ loading: true, error: null });
    getWeatherTable(board.bounds)
      .then(() => {
        if (!cancelled) setWeatherState({ loading: false, error: null });
      })
      .catch((err: unknown) => {
        if (!cancelled) setWeatherState({ loading: false, error: err instanceof Error ? err.message : "Weather is unavailable right now." });
      });
    return () => {
      cancelled = true;
    };
  }, [def.kind, board.bounds]);

  const retryWeather = () => {
    setWeatherState({ loading: true, error: null });
    getWeatherTable(board.bounds, true)
      .then(() => setWeatherState({ loading: false, error: null }))
      .catch((err: unknown) => setWeatherState({ loading: false, error: err instanceof Error ? err.message : "Weather is unavailable right now." }));
  };

  // Preload station + seeker administrative hierarchies
  useEffect(() => {
    if (def.kind !== "admin-match") {
      setAdminState({ loading: false, error: null, seekerAreas: null, stationAdmins: null });
      setAdminGeoState({ loading: false, error: null, ringsById: null });
      return;
    }
    let cancelled = false;
    setAdminState({ loading: true, error: null, seekerAreas: null, stationAdmins: null });
    setAdminGeoState({ loading: false, error: null, ringsById: null });
    Promise.all([fetchStationAdmins(board.stations, board.bounds), fetchPointAdmins(seeker)])
      .then(([stationAdmins, seekerAreas]) => {
        if (!cancelled) setAdminState({ loading: false, error: null, seekerAreas, stationAdmins });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setAdminState({
            loading: false,
            error: err instanceof Error ? err.message : "Administrative boundaries are unavailable right now.",
            seekerAreas: null,
            stationAdmins: null,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [def.kind, board.stations, board.bounds, seeker.lat, seeker.lng, adminRetry]);

  // Load boundary polygons for the divisions at this question's rank so they light up on the map.
  useEffect(() => {
    if (def.kind !== "admin-match") {
      setAdminGeoState({ loading: false, error: null, ringsById: null });
      return;
    }
    if (adminState.loading || adminState.error || !adminState.stationAdmins) return;
    if (adminRank === 0 || !adminDivisions.length) {
      setAdminGeoState({ loading: false, error: null, ringsById: {} });
      return;
    }
    let cancelled = false;
    setAdminGeoState({ loading: true, error: null, ringsById: null });
    fetchAdminGeometries(adminDivisions, config.center)
      .then((ringsById) => {
        if (!cancelled) setAdminGeoState({ loading: false, error: null, ringsById });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setAdminGeoState({
            loading: false,
            error: err instanceof Error ? err.message : "Couldn't load administrative division boundaries.",
            ringsById: null,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    def.kind,
    adminRank,
    adminDivisions,
    adminState.loading,
    adminState.error,
    adminState.stationAdmins,
    config.center.lat,
    config.center.lng,
    adminRetry,
  ]);

  const retryAdmin = () => setAdminRetry((t) => t + 1);

  // Map previews (markers/circles/divisions + colored answer-area regions)
  useEffect(() => {
    const areas = answerAreas.length ? answerAreas : undefined;
    if (def.kind === "radar" && pending.params.radiusM) {
      setMapPreview({ kind: "radar", center: seeker, radiusM: pending.params.radiusM, answerAreas: areas });
    } else if (def.kind === "thermometer") {
      setMapPreview({ kind: "thermo", from: prevAnchor, to: seeker, answerAreas: areas });
    } else if (needPoi && poiState.result) {
      const cos = Math.cos((seeker.lat * Math.PI) / 180);
      const sorted = [...poiState.result.features].sort((a, b) => {
        const da = ((a.lng - seeker.lng) * cos) ** 2 + (a.lat - seeker.lat) ** 2;
        const db = ((b.lng - seeker.lng) * cos) ** 2 + (b.lat - seeker.lat) ** 2;
        return da - db;
      });
      setMapPreview({ kind: "poi", pois: sorted.slice(0, 320), poisTruncated: poiState.result.truncated, answerAreas: areas });
    } else if (def.kind === "tentacle" && pending.params.radiusM) {
      setMapPreview({ kind: "radar", center: seeker, radiusM: pending.params.radiusM, answerAreas: areas });
    } else if (def.kind === "admin-match") {
      // Kept on the map while the question is pending; store clears it when answered/vetoed.
      if (adminPreview) setMapPreview({ ...adminPreview, answerAreas: areas });
      else setMapPreview(areas ? { kind: "answer-areas", answerAreas: areas } : null);
    } else if (areas) {
      setMapPreview({ kind: "answer-areas", answerAreas: areas });
    } else {
      setMapPreview(null);
    }
  }, [def.kind, pending.params.radiusM, seeker, prevAnchor, needPoi, poiState.result, setMapPreview, adminPreview, answerAreas]);

  // Leaving the composer normally clears the division highlight; keep it only when the
  // admin question was actually asked (its pending card stays on screen until answered).
  useEffect(() => {
    return () => {
      const st = useGame.getState();
      if (st.mapPreview?.kind !== "admin") return;
      if (st.pendingQuestion?.kind === "admin-match") return;
      st.setMapPreview(null);
    };
  }, [def.id]);

  const loadingPoi = needPoi && poiState.loading;
  const poiError = needPoi && poiState.error;
  const weatherBlocked = def.kind === "weather" && (weatherState.loading || !!weatherState.error);
  const customInvalid = !!def.custom && (!custom || !custom.valid);
  const canAsk = !blocked && !banned && !blockReason && thermometerOk && !loadingPoi && !poiError && !weatherBlocked && !adminBlocked && !customInvalid;

  let disabledWhy = "";
  if (blocked) disabledWhy = "Tentacles aren't available in Small games.";
  else if (banned) disabledWhy = `${CATEGORY_META[def.category].label} questions are banned for the rest of the round.`;
  else if (blockReason) disabledWhy = blockReason;
  else if (customInvalid) disabledWhy = "Enter a distance between 0 and 500 in your selected unit.";
  else if (!thermometerOk) disabledWhy = `Travel at least ${formatDistanceMeters(thermometerMissing, config.units)} further from your last question spot before asking.`;
  else if (loadingPoi) disabledWhy = `Finding ${POI_META[def.poi!].plural} on the board…`;
  else if (poiError) disabledWhy = poiError;
  else if (def.kind === "weather" && weatherState.loading) disabledWhy = "Reading live weather over the board…";
  else if (def.kind === "weather" && weatherState.error) disabledWhy = weatherState.error;
  else if (def.kind === "admin-match" && adminState.error) disabledWhy = adminState.error;
  else if (def.kind === "admin-match" && adminGeoState.error) disabledWhy = adminGeoState.error;
  else if (def.kind === "admin-match" && adminGeoBlocked) disabledWhy = "Highlighting administrative divisions on the map…";
  else if (def.kind === "admin-match" && !adminDataReady) disabledWhy = "Looking up administrative boundaries for every station…";

  const handleAsk = async () => {
    if (!canAsk) return;
    const fresh = useGame.getState();
    const pq = buildPending(def, { config, seeker: fresh.seeker, lastQuestionAt: fresh.lastQuestionAt, history: fresh.history, expertAsked: fresh.expertAsked }, custom ? { meters: custom.meters, label: custom.label } : undefined);
    if (pq.kind === "admin-match") pq.prompt = adminPromptText;
    askQuestion(pq);
    // askQuestion clears stale previews; restore the division highlight so the asked
    // admin question stays lit while the hider answers it.
    if (pq.kind === "admin-match" && adminPreview) setMapPreview(adminPreview);
    if (fresh.autoAnswer) {
      if (isAutoComputableKind(pq.kind, !!pq.params.poiKey)) {
        // Try mode shows the auto-answer to the hider first so they can confirm, or play
        // Veto / Randomize from hand, before it is applied; Sandbox auto-applies immediately.
        if (playMode !== "try") await answerPending();
      } else if (!twoDeviceMode) {
        // Photos and field questions need the hider's manual input (Sandbox only; in
        // Play/Try the hider answers on their own device).
        useGame.getState().setRole("hider");
        setPickMode(null);
      }
    }
  };

  const catMeta = CATEGORY_META[def.category];
  const rewardLines = rewardPreviewLines(config.mode, pending);
  const poiMeta = def.poi ? POI_META[def.poi] : null;
  const weatherMeta = def.weather ? WEATHER_META[def.weather] : null;
  const isExpert = config.mode === "expert";

  return (
    <div className="composer">
      <button type="button" className="back-link" onClick={() => selectDef(null)}>
        <ArrowLeft size={15} /> All {catMeta.plural} questions
      </button>

      <div className="composer-head">
        <span className={`q-icon big ${def.category}`}>{def.icon}</span>
        <div>
          <span className="q-cat">
            {catMeta.icon} {catMeta.label}
            {def.sizes && def.sizes.length < 3 && <em> · {def.sizes.map((s) => s[0].toUpperCase() + s.slice(1)).join(" / ")}</em>}
          </span>
          <h2>{def.label}</h2>
        </div>
      </div>

      <div className="prompt-card">
        <span className="prompt-label">ASK THE HIDER</span>
        <p className="prompt-text">“{adminPromptText}”</p>
        <div className="reward-lines">
          {rewardLines.map((line, i) => (
            <span key={i} className={`reward-line ${isExpert && i === 1 && rewardLines.length > 1 ? "penalty" : ""}`}>
              <strong>{line.label}</strong> → {line.reward}
              {isExpert && i === 1 && rewardLines.length > 1 && <em>2×</em>}
            </span>
          ))}
        </div>
        {def.description && <p className="photo-desc">{def.description}</p>}
        <AnswerOptions pending={pending} adminSeekerName={adminSeekerArea?.name ?? null} areaColors={areaColors} />
      </div>

      {def.kind === "radar" && def.custom && (
        <div className="composer-field">
          <label htmlFor="custom-dist">Distance from the seekers</label>
          <div className="input-with-unit">
            <input
              id="custom-dist"
              type="number"
              min={0.1}
              max={500}
              step="any"
              value={customDistance}
              onChange={(e) => setCustomDistance(e.target.value)}
              autoFocus
            />
            <span>{config.units === "metric" ? "km" : "mi"}</span>
          </div>
          <p className="field-help">Choose any distance for the Radar. It stays fixed when you ask; the circle on the map updates as you type.</p>
        </div>
      )}

      {needPoi && (
        <div className={`data-status ${poiError ? "error" : poiState.result ? "ok" : "loading"}`}>
          {poiState.loading && (
            <>
              <LoaderCircle size={16} className="spin" />
              <span>
                Finding {poiMeta?.plural} on and around the board on OpenStreetMap…
              </span>
            </>
          )}
          {poiState.result && !poiError && (
            <>
              <CheckCircle2 size={16} />
              <span>
                <strong>{poiState.result.features.length}</strong> {poiState.result.features.length === 1 ? poiMeta?.label.toLowerCase() : poiMeta?.plural} found in or near the board (within the relevant reach). Gold dots show them on the map.
                {poiState.result.truncated && " Results were capped — nearest matches may be approximate."}
              </span>
            </>
          )}
          {poiError && (
            <>
              <AlertTriangle size={16} />
              <span>{poiState.error}</span>
              <button type="button" className="mini-btn" onClick={retryPoi}>
                <RefreshCw size={13} /> Retry
              </button>
            </>
          )}
        </div>
      )}

      {def.kind === "tentacle" && !needPoi && (
        <div className="data-status warn">
          <AlertTriangle size={16} />
          <span>
            <strong>Field check.</strong> Metro lines aren&apos;t auto-solved. The hider tells you whether they&apos;re within reach and names the line; the board
            won&apos;t be chopped for this one.
          </span>
        </div>
      )}

      {def.kind === "admin-match" && (
        <div
          className={`data-status ${adminState.error || adminGeoState.error ? "error" : !adminDataReady || adminGeoBlocked ? "loading" : "ok"}`}
        >
          {!adminState.error && !adminGeoState.error && (!adminDataReady || adminGeoBlocked) && (
            <>
              <LoaderCircle size={16} className="spin" />
              <span>
                {adminState.loading || !adminDataReady
                  ? `Preparing administrative boundaries for all ${board.stations.length} stations and the seekers' spot… (preloaded in the background and saved in this browser)`
                  : `Lighting up ${adminDivisions.length} administrative division${adminDivisions.length === 1 ? "" : "s"} on the map…`}
              </span>
            </>
          )}
          {adminDataReady && !adminGeoBlocked && !adminGeoState.error && (
            <>
              <CheckCircle2 size={16} />
              <span>
                <strong>Your {adminRank === 0 ? "country" : `${ordinal(adminRank)} admin division`}:</strong>{" "}
                {adminRank === 0
                  ? adminSeekerArea?.name ?? "not mapped"
                  : adminSeekerArea
                    ? `${adminSeekerArea.name} (OSM admin level ${adminSeekerArea.level})`
                    : "none mapped"}
                {adminRank > 0 && adminDivisions.length > 0 && (
                  <>
                    {" "}· {adminDivisions.length} division{adminDivisions.length === 1 ? "" : "s"} at this rank highlighted on the map:{" "}
                    {adminDivisions.map((d, i) => (
                      <span key={d.id} className={`admin-inline-item ${adminAreaKey(d) === adminAreaKey(adminSeekerArea) ? "seeker" : ""}`}>
                        {d.name}
                        {i < adminDivisions.length - 1 ? "," : ""}
                      </span>
                    ))}
                  </>
                )}
                {adminRank > 0 && adminDivisions.length === 0 ? " · no divisions at this rank are mapped for the stations on this board." : ""}{" "}
                {adminSeekerArea
                  ? `On a Yes, stations in ${adminSeekerArea.name} stay; on a No, they are eliminated.`
                  : "On a Yes, stations with no mapped division at this rank stay; on a No, they are eliminated."}
              </span>
            </>
          )}
          {(adminState.error || adminGeoState.error) && (
            <>
              <AlertTriangle size={16} />
              <span>{adminState.error ?? adminGeoState.error}</span>
              <button type="button" className="mini-btn" onClick={retryAdmin}>
                <RefreshCw size={13} /> Retry
              </button>
            </>
          )}
        </div>
      )}

      {def.kind === "weather" && (
        <div className={`data-status ${weatherState.error ? "error" : weatherState.loading ? "loading" : "ok"}`}>
          {weatherState.loading && (
            <>
              <LoaderCircle size={16} className="spin" />
              <span>Sampling live {weatherMeta?.metricLabel} across the board with Open-Meteo…</span>
            </>
          )}
          {!weatherState.loading && !weatherState.error && (
            <>
              <CheckCircle2 size={16} />
              <span>Live weather is ready. The app compares the hider&apos;s spot with the seekers&apos; spot and chops the board wherever the reading disagrees.</span>
            </>
          )}
          {weatherState.error && (
            <>
              <AlertTriangle size={16} />
              <span>{weatherState.error}</span>
              <button type="button" className="mini-btn" onClick={retryWeather}>
                <RefreshCw size={13} /> Retry
              </button>
            </>
          )}
        </div>
      )}

      {isThermo && (
        <div className={`data-status ${thermometerOk ? "ok" : "warn"}`}>
          {thermometerOk ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
          <span>
            {thermometerOk ? (
              <>
                You&apos;ve travelled <strong>{formatDistanceMeters(traveledM, config.units)}</strong> since your last question spot. Required: {formatDistanceMeters(distM, config.units)}. ✓
              </>
            ) : (
              <>
                You&apos;ve travelled <strong>{formatDistanceMeters(traveledM, config.units)}</strong> since your last question spot. Travel{" "}
                <strong>{formatDistanceMeters(thermometerMissing, config.units)}</strong> more to ask this Thermometer. Move the seekers on the map once you&apos;ve
                moved for real.
              </>
            )}
          </span>
          {!thermometerOk && (
            <button type="button" className="mini-btn" onClick={() => setPickMode("seeker")}>
              <Crosshair size={13} /> Move seekers
            </button>
          )}
        </div>
      )}

      {manual && (
        <div className="data-status warn">
          <Info size={16} />
          <span>
            {def.kind === "photo"
              ? "Photos can't be auto-chopped. The hider will send the photo (or say they can't answer) and still draws cards — use the visual clues to chop manually if you like."
              : def.kind === "field-match" || def.kind === "field-measure"
                ? "Field check: this geographic category isn't auto-solved. The hider verifies the answer on the ground and still draws cards, but the board won't be chopped."
                : "The hider verifies this one on the ground; no auto-chop."}
          </span>
        </div>
      )}

      {pending.repeatCount > 0 && config.mode === "standard" && (
        <div className="data-status warn">
          <Info size={16} />
          <span>
            <strong>Repeat question ×{pending.repeatCount + 1}.</strong> The hider gets the full reward {pending.repeatCount + 1} times, one after another.
          </span>
        </div>
      )}

      <div className="ask-from">
        <div className="ask-from-text">
          <span>ASKING FROM</span>
          <strong>{formatCoord(seeker)}</strong>
        </div>
        <button type="button" className="mini-btn" onClick={() => setPickMode("seeker")}>
          <MapPin size={13} /> Move on map
        </button>
      </div>

      {disabledWhy && (!canAsk || loadingPoi) ? (
        <div className="ask-warning">
          <AlertTriangle size={15} />
          <span>{disabledWhy}</span>
        </div>
      ) : (
        <div className="ask-hint">
          <Sparkles size={15} />
          <span>
            {playMode === "play"
              ? "The question is sent to the hider's device. They see a suggested truthful answer, confirm it once they've answered you, and then draw cards. The board updates automatically."
              : playMode === "try" && autoAnswer && autoComputable
                ? `Try mode prepares the auto-answer on the hider's device. They can confirm it (adds ${config.size === "large" ? 20 : 10} min to the clock), or play a Veto / Randomize card from hand (+10 min each).`
                : playMode === "try"
                  ? "Field checks wait for the hider's device: they answer on the ground, confirm, then pick cards. The board updates automatically."
                  : autoAnswer && autoComputable
                    ? "Instant answers is on: the app answers from the hider's spot, chops the board and deals cards right away."
                    : "The question goes to the hider. Switch to Hider view to Veto, Randomize or answer truthfully."}
          </span>
        </div>
      )}

      <button type="button" className="btn primary wide" disabled={!canAsk} onClick={handleAsk}>
        Ask the hider
        <ArrowRight size={18} />
      </button>
      <button type="button" className="btn ghost wide subtle" onClick={() => selectDef(null)}>
        Pick another question
      </button>
    </div>
  );
}
