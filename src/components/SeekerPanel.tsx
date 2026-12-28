import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  Ban,
  Check,
  ChevronRight,
  Clock,
  Eye,
  Flag,
  Info,
  Layers,
  LoaderCircle,
  Lock,
  MessageCircleQuestion,
  Repeat2,
  Sparkles,
  Timer,
  Zap,
} from "lucide-react";
import {
  askBlockReason,
  bannedCategoriesOf,
  blockingCurseOf,
  categoriesFor,
  expertAskedInCycle,
  handLimitOf,
  useGame,
} from "../store";
import {
  CATEGORY_META,
  DISTANCE_OPTIONS_LOOKUP,
  askKeyFor,
  getDefsFor,
  isAutoComputableKind,
  ordinal,
} from "../data/questions";
import { repeatCountFor } from "../lib/pending";
import { SIZE_META, formatDistanceMeters, formatShortDuration } from "../lib/geo";
import type { Category, PendingQuestion, QuestionDef, QuestionRecord } from "../types";
import QuestionComposer from "./QuestionComposer";
import AnswerOptions from "./AnswerOptions";
import { useTick } from "../hooks";

function groupDefs(defs: QuestionDef[]): Array<{ group: string; items: QuestionDef[] }> {
  const map = new Map<string, QuestionDef[]>();
  for (const d of defs) {
    const arr = map.get(d.group) ?? [];
    arr.push(d);
    map.set(d.group, arr);
  }
  return [...map.entries()].map(([group, items]) => ({ group, items }));
}

export default function SeekerPanel() {
  const config = useGame((s) => s.config)!;
  const board = useGame((s) => s.board)!;
  const phase = useGame((s) => s.phase);
  const gameStarted = useGame((s) => s.gameStarted);
  const pendingQuestion = useGame((s) => s.pendingQuestion);
  const selectedDefId = useGame((s) => s.selectedDefId);
  const selectedCategory = useGame((s) => s.selectedCategory);
  const selectCategory = useGame((s) => s.selectCategory);
  const seeker = useGame((s) => s.seeker);
  const hand = useGame((s) => s.hand);
  const history = useGame((s) => s.history);
  const activeCurses = useGame((s) => s.activeCurses);
  const flags = useGame((s) => s.flags);
  useTick(1000);
  const nowSec = Math.floor(useGame.getState().elapsedSec + (useGame.getState().clockRunning && useGame.getState().clockStartedAt ? Math.max(0, (Date.now() - useGame.getState().clockStartedAt!) / 1000) : 0));

  const categories = categoriesFor(config.mode, config.size);
  const activeCategory: Category = selectedCategory && categories.includes(selectedCategory) ? selectedCategory : categories[0];
  const defs = useMemo(() => getDefsFor(config.mode, config.size, activeCategory), [config.mode, config.size, activeCategory]);
  const selectedDef = useMemo(
    () => (selectedDefId ? getDefsFor(config.mode, config.size).find((d) => d.id === selectedDefId) ?? null : null),
    [selectedDefId, config.mode, config.size],
  );
  const banned = bannedCategoriesOf({ activeCurses });
  const blocking = blockingCurseOf({ activeCurses });
  const blockReason = useGame((s) => askBlockReason(s));
  const autoAnswer = useGame((s) => s.autoAnswer);
  const setRole = useGame((s) => s.setRole);
  const answerPending = useGame((s) => s.answerPending);
  const busy = useGame((s) => s.busy);
  const enterEndgame = useGame((s) => s.enterEndgame);
  const pushToast = useGame((s) => s.pushToast);

  const expertAsked = useGame((s) => s.expertAsked);
  const askedSet = useMemo(
    () => (config.mode === "expert" ? expertAskedInCycle({ config, expertAsked }, activeCategory) : new Set<string>()),
    [config, expertAsked, activeCategory],
  );

  const remainingPct = board.total > 0 ? (board.remaining / board.total) * 100 : 0;
  const answeredCount = history.filter((h) => h.status === "answered").length;
  const playMode = config.playMode ?? "sandbox";
  const roleLocked = playMode === "play" || playMode === "try";

  const handlePendingAuto = async () => {
    if (!pendingQuestion) return;
    if (isAutoComputableKind(pendingQuestion.kind, !!pendingQuestion.params.poiKey)) {
      await answerPending();
    } else {
      setRole("hider");
      pushToast("info", "Hider's turn", "This one needs the hider's answer. Hand the device over or answer it yourself.");
    }
  };

  return (
    <div className="side-panel seeker-panel">
      <div className="panel-scroll">
        <div className="seeker-summary">
          <div className="summary-cell">
            <span>Zones left</span>
            <strong>{remainingPct < 10 ? remainingPct.toFixed(1) : Math.round(remainingPct)}%</strong>
          </div>
          <div className="summary-cell">
            <span>Answered</span>
            <strong>{answeredCount}</strong>
          </div>
          <div className="summary-cell">
            <span>Hider hand</span>
            <strong>
              {hand.length}/{handLimitOf({ flags })}
            </strong>
          </div>
          <div className="summary-cell">
            <span>Clock</span>
            <strong className="mono">{formatShortDuration(nowSec)}</strong>
          </div>
        </div>

        {phase === "seeking" && !gameStarted && (
          <div className="panel-banner amber">
            <span className="banner-icon">⏳</span>
            <div>
              <strong>Waiting for the hider to start the game</strong>
              <p>
                {playMode === "sandbox"
                  ? "Switch to Hider view, set the hideout, then press “Start the game”."
                  : "The hider sets their station on their own device and presses “Start the game”. The clock stays at 0 until then; pressing it starts the clock at 0 and locks their hideout."}
              </p>
            </div>
          </div>
        )}

        {phase === "endgame" && (
          <div className="panel-banner endgame-banner">
            <span className="banner-icon">
              <Flag size={18} />
            </span>
            <div>
              <strong>Endgame underway</strong>
              <p>
                The map is zoomed to the hider&apos;s {formatDistanceMeters(SIZE_META[config.size].zoneRadiusM, config.units, 0)} hiding zone, greyed outside the
                zone. You can still ask questions as normal — the round ends when the hider is found.
              </p>
            </div>
          </div>
        )}

        {pendingQuestion ? (
          <PendingSeekerCard
            pending={pendingQuestion}
            busy={busy}
            autoAnswer={autoAnswer}
            playMode={playMode}
            onAuto={handlePendingAuto}
            onSwitch={() => setRole("hider")}
          />
        ) : selectedDef ? (
          <QuestionComposer def={selectedDef} />
        ) : (
          <>
            {phase === "moving" && (
              <div className="panel-banner coral">
                <span className="banner-icon">🚚</span>
                <div>
                  <strong>The hider played Move</strong>
                  <p>Clock paused, board frozen. They&apos;re choosing a new hideout; the board resets once they confirm. No questions until then.</p>
                </div>
              </div>
            )}
            {phase === "seeking" && blocking && (
              <div className="panel-banner coral">
                <span className="banner-icon">{blocking.icon}</span>
                <div>
                  <strong>{blocking.title} is active</strong>
                  <p>{blocking.block === "questions" || blocking.block === "both" ? "No questions until the seekers finish the task and the hider clears the curse." : "Transit is blocked until the hider clears the curse."} Switch to Hider view to clear it.</p>
                </div>
              </div>
            )}
            {phase === "seeking" && gameStarted && !blocking && blockReason && (
              <div className="panel-banner amber">
                <span className="banner-icon">✋</span>
                <div>
                  <strong>Hold on</strong>
                  <p>{blockReason}</p>
                </div>
              </div>
            )}

            {config.mode === "expert" ? (
              <div className="expert-strip">
                <span className="expert-strip-tag">
                  <Zap size={12} /> EXPERT MODE
                </span>
                <p>
                  Wrong guesses pay double. A <strong>No</strong> on Radar, Matching or Thermometer deals the hider <strong>4 cards, keep 2</strong> instead of 2, keep 1.
                  You can&apos;t repeat a question until every question in its category has been asked.
                </p>
              </div>
            ) : (
              <div className="standard-strip">
                <Info size={14} />
                <p>Same question again? The hider gets the full reward again for every repeat. Ask once, ask well.</p>
              </div>
            )}

            <div className="cat-tabs" role="tablist" aria-label="Question categories">
              {categories.map((cat) => {
                const meta = CATEGORY_META[cat];
                const isBanned = banned.has(cat);
                return (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeCategory === cat}
                    key={cat}
                    className={`cat-tab ${activeCategory === cat ? "active" : ""} ${isBanned ? "banned" : ""}`}
                    onClick={() => selectCategory(cat)}
                  >
                    <span>{isBanned ? <Lock size={13} /> : meta.icon}</span>
                    {meta.label}
                    {isBanned && <em>ban</em>}
                  </button>
                );
              })}
            </div>

            <div className="cat-head">
              <div>
                <h2>
                  {CATEGORY_META[activeCategory].icon} {CATEGORY_META[activeCategory].label}
                </h2>
                <p>{CATEGORY_META[activeCategory].blurb}</p>
              </div>
              <span className="count-pill">{defs.length} questions</span>
            </div>

            {banned.has(activeCategory) ? (
              <div className="empty-card banned">
                <span className="empty-icon">
                  <Ban size={24} />
                </span>
                <strong>{CATEGORY_META[activeCategory].label} is banned</strong>
                <p>
                  A curse disabled this category for the rest of the round. Pick another category — or hope for a better roll next round.
                </p>
                {!roleLocked && (
                  <button type="button" className="mini-btn" onClick={() => setRole("hider")}>
                    <Eye size={13} /> View active curses
                  </button>
                )}
              </div>
            ) : defs.length === 0 ? (
              <div className="empty-card">
                <span className="empty-icon">🗺️</span>
                <strong>No {CATEGORY_META[activeCategory].label} questions at this game size</strong>
                <p>This category isn&apos;t available in {config.size} games. Try a larger board or another category.</p>
              </div>
            ) : (
              <div className="question-list">
                {groupDefs(defs).map((g) => (
                  <div className="q-group" key={g.group}>
                    <div className="q-group-title">
                      <span>{g.group}</span>
                      <i />
                    </div>
                    <div className="q-rows">
                      {g.items.map((def) => {
                        const isAskedExpert = config.mode === "expert" && askedSet.has(def.id);
                        const repeat =
                          config.mode === "standard" && !def.custom
                            ? repeatCountFor(history, askKeyFor(def, config.units, undefined, undefined))
                            : 0;
                        const opt = def.distId ? DISTANCE_OPTIONS_LOOKUP[def.distId]?.[config.units] : null;
                        const field = def.kind === "field-match" || def.kind === "field-measure" || (def.kind === "tentacle" && !def.poi);
                        const isAdmin = def.kind === "admin-match";
                        return (
                          <button
                            type="button"
                            key={def.id}
                            className={`q-row ${isAskedExpert ? "asked" : ""}`}
                            disabled={isAskedExpert}
                            onClick={() => useGame.getState().selectDef(def.id)}
                            title={isAskedExpert ? "Already asked in this category cycle" : undefined}
                          >
                            <span className={`q-icon ${def.category}`}>{def.icon}</span>
                            <span className="q-row-text">
                              <strong>{def.label}</strong>
                              <em>
                                {def.kind === "radar" && opt ? `Are you within ${opt.label} of me?` : null}
                                {def.kind === "thermometer" && opt ? `After traveling ${opt.label}, hotter or colder?` : null}
                                {def.kind === "radar" && def.custom ? "Pick any distance" : null}
                                {def.kind === "photo" ? "Send a photo — no auto-chop" : null}
                                {def.kind === "weather" ? "Live Open-Meteo comparison" : null}
                                {field ? "Field check — no auto-chop" : null}
                                {def.kind === "poi-match" && def.poi ? "Auto-solved from OpenStreetMap" : null}
                                {def.kind === "poi-measure" && def.poi ? "Auto-solved from OpenStreetMap" : null}
                                {def.kind === "tentacle" && def.poi ? "Auto-solved from OpenStreetMap" : null}
                                {isAdmin
                                  ? def.adminRank === 0
                                    ? "Auto-solved · same country"
                                    : `Auto-solved · lights up ${ordinal(def.adminRank ?? 1)} admin divisions on the map`
                                  : null}
                              </em>
                            </span>
                            <span className="q-row-end">
                              {isAskedExpert ? (
                                <span className="q-flag asked">
                                  <Check size={12} /> Asked
                                </span>
                              ) : repeat > 0 ? (
                                <span className="q-flag repeat">
                                  <Repeat2 size={12} /> ×{repeat + 1}
                                </span>
                              ) : field ? (
                                <span className="q-flag field">Field</span>
                              ) : isAdmin ? (
                                <span className="q-flag admin">OSM</span>
                              ) : null}
                              <ChevronRight size={17} />
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        <HistoryLog history={history} />

        {phase === "seeking" && (
          <div className="endgame-entry bottom">
            <button type="button" className="btn dark wide" onClick={() => enterEndgame()}>
              <Flag size={15} /> Enter endgame
            </button>
            <p>
              Only possible while the seekers are inside the hider&apos;s {formatDistanceMeters(SIZE_META[config.size].zoneRadiusM, config.units, 0)} hiding zone. Entering
              clears all questions, zooms the map into the zone and greys out everything outside it.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function PendingSeekerCard({
  pending,
  busy,
  autoAnswer,
  playMode,
  onAuto,
  onSwitch,
}: {
  pending: PendingQuestion;
  busy: string | null;
  autoAnswer: boolean;
  playMode: "play" | "try" | "sandbox";
  onAuto: () => void;
  onSwitch: () => void;
}) {
  const canAuto = isAutoComputableKind(pending.kind, !!pending.params.poiKey);
  const mapPreview = useGame((s) => s.mapPreview);
  const areaColors = useMemo(
    () => Object.fromEntries((mapPreview?.answerAreas ?? []).map((a) => [a.option, a.color])),
    [mapPreview?.answerAreas],
  );
  return (
    <div className="pending-card seeker-pending">
      <div className="pending-top">
        <span className="pending-kicker">
          <span className="waiting-dot" /> QUESTION SENT · WAITING FOR HIDER
        </span>
        <span className="pending-cat">
          {CATEGORY_META[pending.category].icon} {CATEGORY_META[pending.category].label}
        </span>
      </div>
      <div className="pending-q">
        <span className={`q-icon big ${pending.category}`}>{pending.icon}</span>
        <div>
          <h2>{pending.label}</h2>
          <p className="prompt-text">“{pending.prompt}”</p>
        </div>
      </div>
      <AnswerOptions pending={pending} areaColors={areaColors} />
      <div className="pending-waiting">
        <div className="typing-dots">
          <span />
          <span />
          <span />
        </div>
        <p>
          {playMode === "play"
            ? "Waiting for the hider to answer on their device. The map and board update automatically as soon as they confirm their suggested answer."
            : playMode === "try"
              ? "Waiting for the hider's device to answer/confirm. The board updates automatically when they do."
              : "The hider is checking their spot, or deciding whether to Veto or Randomize."}
        </p>
      </div>
      {playMode !== "play" && playMode !== "try" && (
        <button type="button" className="btn primary wide" onClick={onSwitch}>
          <Eye size={17} /> Switch to Hider view
        </button>
      )}
      {autoAnswer && canAuto && (
        <button type="button" className="btn ghost wide" onClick={onAuto} disabled={busy !== null}>
          {busy ? <LoaderCircle size={16} className="spin" /> : <Sparkles size={16} />}
          {busy ?? "Auto-answer from the hider's spot"}
        </button>
      )}
      {!autoAnswer && canAuto && playMode !== "play" && playMode !== "try" && (
        <p className="pending-tip">
          <Info size={13} /> Tip: flip on <strong>Instant answers</strong> in the header to auto-answer solo next time.
        </p>
      )}
    </div>
  );
}

function HistoryLog({ history }: { history: QuestionRecord[] }) {
  const [open, setOpen] = useState(true);
  const items = [...history].reverse();
  return (
    <div className="history-block">
      <button type="button" className="history-head" onClick={() => setOpen((o) => !o)}>
        <span>
          <Clock size={14} /> Question log <em>{history.filter((h) => h.status !== "info").length}</em>
        </span>
        <ChevronRight size={16} className={open ? "rot90" : ""} />
      </button>
      {open && (
        <div className="history-list">
          {items.length === 0 && (
            <div className="history-empty">
              <span>📭</span>
              <p>No questions yet. The board is still whole. Pick a category above to start chopping.</p>
            </div>
          )}
          {items.map((h) => (
            <div className={`history-item ${h.status}`} key={h.id}>
              <span className={`hist-icon ${h.category}`}>{h.icon}</span>
              <div className="hist-main">
                <div className="hist-top">
                  <strong>{h.shortLabel || h.prompt}</strong>
                  {h.answerLabel && <span className={`answer-pill ${pillClass(h.answer)}`}>{h.answerLabel}</span>}
                </div>
                <div className="hist-meta">
                  <span className="mono">{formatClockShort(h.atSec)}</span>
                  {h.status === "answered" && typeof h.eliminated === "number" && (
                    <span>
                      {h.eliminated > 0 ? `cut ${h.eliminated} station zone${h.eliminated === 1 ? "" : "s"}` : "no zones cut"}
                    </span>
                  )}
                  {h.reward && (
                    <span className="hist-reward">
                      <Layers size={11} /> draw {h.reward.draw}, keep {h.reward.keep}
                    </span>
                  )}
                  {h.status === "vetoed" && <span>Veto burned</span>}
                  {h.status === "randomized" && <span>replaced by random question</span>}
                </div>
                {h.detail && <p className="hist-detail">{h.detail}</p>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function pillClass(answer?: string): string {
  if (!answer) return "neutral";
  if (["yes", "hotter", "closer", "higher", "photo", "named"].includes(answer)) return "positive";
  if (["no", "colder", "further", "lower", "outside", "vetoed", "randomized"].includes(answer)) return "negative";
  return "neutral";
}

function formatClockShort(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const ss = s % 60;
  return `${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}
