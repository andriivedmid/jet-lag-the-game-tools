import type {
  Category,
  GameConfig,
  Mode,
  PendingQuestion,
  QuestionDef,
  QuestionRecord,
} from "../types";
import { askKeyFor, distanceForDef, getPrompt } from "../data/questions";
import { uid } from "./geo";

export interface PendingBuildState {
  config: GameConfig;
  seeker: LatLngLike;
  lastQuestionAt: LatLngLike | null;
  history: QuestionRecord[];
  expertAsked: Partial<Record<Category, string[]>>;
}

type LatLngLike = { lat: number; lng: number };

export function repeatCountFor(history: QuestionRecord[], askKey: string): number {
  return history.filter((h) => h.askKey === askKey && (h.status === "answered" || h.status === "vetoed")).length;
}

export function buildPending(
  def: QuestionDef,
  st: PendingBuildState,
  custom?: { meters: number; label: string },
): PendingQuestion {
  const { config, seeker } = st;
  const { mode, size, units } = config;
  const dist = distanceForDef(def, units);
  const customLabel = def.custom ? custom?.label : undefined;
  const prompt = getPrompt(def, units, customLabel);
  const params: PendingQuestion["params"] = {};
  if (def.kind === "radar") {
    if (def.custom) {
      params.radiusM = custom?.meters ?? 1609.344;
      params.radiusLabel = custom?.label ?? "1 mi";
      params.custom = true;
    } else if (dist) {
      params.radiusM = dist.meters;
      params.radiusLabel = dist.label;
    }
  }
  if (def.kind === "thermometer" && dist) {
    params.distanceM = dist.meters;
    params.distanceLabel = dist.label;
  }
  if ((def.kind === "tentacle" || def.kind === "metro-tentacle") && dist) {
    params.radiusM = dist.meters;
    params.radiusLabel = dist.label;
  }
  if (def.poi) params.poiKey = def.poi;
  if (def.kind === "coord-match") params.axis = def.axis;
  if (def.kind === "admin-match" || def.kind === "admin-border") params.adminRank = def.adminRank ?? 0;
  if (def.weather) params.weatherKey = def.weather;
  if (def.kind === "photo") {
    params.photoKey = def.photoKey;
    params.description = def.description;
  }
  const askKey = def.custom
    ? askKeyFor(def, units, custom?.meters, custom?.label)
    : askKeyFor(def, units);
  const repeatCount = mode === "standard" ? repeatCountFor(st.history, askKey) : 0;
  const from = def.kind === "thermometer" ? st.lastQuestionAt ?? config.seekerStart : undefined;
  return {
    id: uid("q"),
    defId: def.id,
    mode,
    category: def.category,
    kind: def.kind,
    group: def.group,
    label: def.label,
    icon: def.icon,
    prompt,
    at: { ...seeker },
    from,
    askedAtSec: 0,
    repeatCount,
    askKey,
    params,
  };
}

export function pendingFromReplacement(original: PendingQuestion, def: QuestionDef, st: PendingBuildState): PendingQuestion {
  const base = buildPending(def, { ...st, config: st.config }, undefined);
  return {
    ...base,
    at: { ...original.at },
    from: def.kind === "thermometer" ? original.from ?? st.lastQuestionAt ?? st.config.seekerStart : undefined,
    isReplacement: true,
    askedAtSec: original.askedAtSec,
  };
}

export function modeLabel(m: Mode): string {
  return m === "expert" ? "Expert Mode" : "Standard";
}
