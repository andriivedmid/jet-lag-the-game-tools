import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  Clock,
  Crosshair,
  Eye,
  Flag,
  Layers,
  LoaderCircle,
  MapPin,
  Navigation,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Trophy,
  X,
} from "lucide-react";
import {
  activeSpecial,
  categoriesFor,
  currentStationOf,
  getElapsedSec,
  handLimitOf,
  useGame,
} from "../store";
import {
  cardKindLabel,
  cardText,
  getCard,
  minutesValue,
  sizedAt,
  timeBonusSummary,
} from "../data/cards";
import { CATEGORY_META } from "../data/questions";
import {
  computeAnswer,
  manualAnswerOptions,
  pendingUsesManualInput,
  rewardFor,
  rewardPreviewLines,
} from "../lib/solver";
import { formatCoord, formatDistanceMeters, formatShortDuration } from "../lib/geo";
import { SIZE_META } from "../lib/geo";
import { stationEmoji } from "../lib/external";
import type { AnswerComputation, HandCard, PendingDraw, PendingQuestion } from "../types";
import { useTick } from "../hooks";
import CardModal, { CardPreviewModal } from "./CardModal";
import HoldButton from "./HoldButton";

function accentOf(kind: string): string {
  return kind === "time" ? "gold" : kind === "powerup" ? "sky" : "coral";
}

function valueLine(card: HandCard, size: "small" | "medium" | "large"): string {
  const def = getCard(card.defId);
  if (def.kind === "time") return `+${minutesValue(def, size)} min`;
  if (def.kind === "curse") return "Curse";
  switch (def.power) {
    case "veto":
      return "Answer blocker";
    case "randomize":
      return "Reroll question";
    case "discard-draw":
      return `−${def.powerDraw?.discard} / +${def.powerDraw?.draw}`;
    case "expand":
      return "+1 hand size";
    case "duplicate":
      return "Copy a card";
    case "move":
      return `${sizedAt(def, def.values?.[0] as [number, number, number], size, 10)} min`;
    default:
      return "";
  }
}

export default function HiderPanel() {
  const config = useGame((s) => s.config)!;
  const board = useGame((s) => s.board)!;
  const phase = useGame((s) => s.phase);
  const gameStarted = useGame((s) => s.gameStarted);
  const startGame = useGame((s) => s.startGame);
  const hider = useGame((s) => s.hider);
  const seeker = useGame((s) => s.seeker);
  const hand = useGame((s) => s.hand);
  const deck = useGame((s) => s.deck);
  const discard = useGame((s) => s.discard);
  const pendingQuestion = useGame((s) => s.pendingQuestion);
  const moveFromStationId = useGame((s) => s.moveFromStationId);
  const draws = useGame((s) => s.draws);
  const activeCurses = useGame((s) => s.activeCurses);
  const flags = useGame((s) => s.flags);
  const bonusMinutes = useGame((s) => s.bonusMinutes);
  const pickMode = useGame((s) => s.pickMode);
  const setPickMode = useGame((s) => s.setPickMode);
  const setHider = useGame((s) => s.setHider);
  const setRole = useGame((s) => s.setRole);
  const confirmMove = useGame((s) => s.confirmMove);
  const clearCurse = useGame((s) => s.clearCurse);
  const claimCurseBonus = useGame((s) => s.claimCurseBonus);
  const endRound = useGame((s) => s.endRound);
  const pushToast = useGame((s) => s.pushToast);

  useTick(1000);
  const nowSec = getElapsedSec(useGame.getState());

  // Let timed curses expire on their own once the game clock passes their deadline.
  useEffect(() => {
    const st = useGame.getState();
    for (const c of st.activeCurses) {
      if (c.expiresAtSec !== undefined && c.expiresAtSec <= nowSec) st.clearCurse(c.id);
    }
  }, [nowSec]);

  const [selectedCardUid, setSelectedCardUid] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

  const handLimit = handLimitOf({ flags });
  const playMode = config.playMode ?? "sandbox";
  const overBy = Math.max(0, hand.length - handLimit);
  const selectedCard = hand.find((c) => c.uid === selectedCardUid) ?? null;
  const size = config.size;

  const timeBonuses = timeBonusSummary(hand, size);
  const timeTotal = timeBonuses.totalMin;

  const useMyLocation = () => {
    if (!navigator.geolocation) {
      pushToast("error", "Location unavailable", "Pick your hideout on the map instead.");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const ok = setHider({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        if (ok)
          pushToast(
            "success",
            phase === "moving" ? "New station selected" : "Hideout set to nearest station",
            phase === "moving" ? "Use the station dot on the map to choose a different one." : "You can keep adjusting it until you press Start the game.",
          );
      },
      (err) => {
        setLocating(false);
        pushToast("error", "Couldn't get your location", err.code === 1 ? "Permission was denied. Pick your hideout on the map instead." : "No location fix. Pick your hideout on the map instead.");
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 15000 },
    );
  };

  const inBoard = hider.lat >= board.bounds.south && hider.lat <= board.bounds.north && hider.lng >= board.bounds.west && hider.lng <= board.bounds.east;
  const currentStation = currentStationOf(useGame.getState());
  const moveBlockedSameStation = phase === "moving" && board.stations.length > 1 && !!moveFromStationId && currentStation?.id === moveFromStationId;
  const fromStation = moveFromStationId ? board.stations.find((s) => s.id === moveFromStationId) ?? null : null;
  // Before Start the game the hider can move freely; during Move they relocate; after Start
  // the hideout is locked until a Move card is played.
  const canMoveHideout = phase === "moving" || (phase === "seeking" && !gameStarted);
  const awaitingStart = phase === "seeking" && !gameStarted;

  return (
    <div className="side-panel hider-panel">
      <div className="panel-scroll">
        <div className="hider-topline">
          <span className="hider-chip">
            <Eye size={13} /> HIDER VIEW
          </span>
          <span>Seekers can&apos;t see this panel.</span>
        </div>

        {awaitingStart && (
          <div className="move-card placement-card">
            <div className="move-card-head">
              <span className="move-icon">🚀</span>
              <div>
                <strong>Set your hideout, then start the game</strong>
                <p>
                  Move your hideout as much as you like — there&apos;s no rush. Press <strong>Start the game</strong> when you&apos;re ready: the seekers&apos;
                  clock is set to 0 and starts running, and your hideout locks. After that, only a Move card can relocate you.
                </p>
              </div>
            </div>
            <div className="move-actions">
              <button type="button" className="btn primary" onClick={() => startGame()}>
                <Play size={15} /> Start the game
              </button>
            </div>
          </div>
        )}

        {/* Secret hideout */}
        <div className="secret-card">
          <div className="secret-head">
            <div>
              <span className="secret-kicker">YOUR SECRET HIDEOUT STATION</span>
              <strong>{currentStation ? `${stationEmoji(currentStation.kind)} ${currentStation.name}` : config.hiderName || "Hider"}</strong>
              <span className="secret-holder">{config.hiderName || "Hider"} · possible hiding locations are stations</span>
            </div>
            <span className="secret-emoji">🫣</span>
          </div>
          <div className="secret-coords">
            <MapPin size={15} />
            <span>{formatCoord(hider)}</span>
          </div>
          <p className="secret-note">
            Answers are computed from this station. Your hiding zone is the dashed {formatDistanceMeters(SIZE_META[size].zoneRadiusM, config.units, 2)} circle around it.{" "}
            {awaitingStart
              ? "Click a yellow station dot, drag the pin, or use a button below to change your station. You can keep adjusting it until you press Start the game."
              : canMoveHideout
                ? "Pick a different station dot, drag the pin, or use a button below, then confirm the Move."
                : "Hideout locked. Only a Move card can relocate you to another station."}
          </p>
          <div className="secret-actions">
            <button
              type="button"
              className={`mini-btn ${pickMode === "hider" ? "active" : ""}`}
              onClick={() => setPickMode(pickMode === "hider" ? null : "hider")}
              disabled={!canMoveHideout}
            >
              <Crosshair size={13} /> Pick station on map
            </button>
            <button type="button" className="mini-btn" onClick={useMyLocation} disabled={locating || !canMoveHideout}>
              {locating ? <LoaderCircle size={13} className="spin" /> : <Navigation size={13} />} Nearest to me
            </button>
          </div>
        </div>

        {phase === "moving" && (
          <div className="move-card">
            <div className="move-card-head">
              <span className="move-icon">🚚</span>
              <div>
                <strong>Move in progress</strong>
                <p>
                  The seekers are frozen and the clock is paused. Click a different yellow station dot on the map (or use the button below), then confirm to reset the
                  board and resume.
                </p>
              </div>
            </div>
            <div className="modal-note info">
              <Clock size={14} /> Tabletop Move gives you {sizedAt(getCard("power-move"), getCard("power-move").values?.[0] as [number, number, number], size, 10)} minutes to reach your new station zone.
            </div>
            {fromStation && (
              <div className="modal-note info">
                <MapPin size={14} /> Moving away from {stationEmoji(fromStation.kind)} {fromStation.name}. Pick a different station{currentStation && currentStation.id !== fromStation.id ? ` — currently ${stationEmoji(currentStation.kind)} ${currentStation.name}` : ""}.
              </div>
            )}
            <div className="move-actions">
              <button type="button" className={`btn ghost ${pickMode === "hider" ? "active-ghost" : ""}`} onClick={() => setPickMode("hider")}>
                <Crosshair size={15} /> Pick station on map
              </button>
              <button type="button" className="btn primary" disabled={!inBoard || moveBlockedSameStation} onClick={confirmMove}>
                Confirm move &amp; reset stations <ArrowRight size={16} />
              </button>
            </div>
            {moveBlockedSameStation && <div className="modal-note warn"><AlertTriangle size={14} /> You&apos;re still at your old station — pick a different one to relocate.</div>}
            {!inBoard && (
              <div className="modal-note warn">
                <AlertTriangle size={14} /> Your new hideout station must be inside the {config.boundary?.length ? "city boundary" : "circular board"}.
              </div>
            )}
          </div>
        )}

        {overBy > 0 && (
          <div className="panel-banner amber">
            <span className="banner-icon">🎒</span>
            <div>
              <strong>Over the hand limit by {overBy}</strong>
              <p>
                You&apos;re holding {hand.length} cards but can only keep {handLimit}. Discard {overBy} card{overBy > 1 ? "s" : ""} below before asking again.
              </p>
            </div>
          </div>
        )}

        {/* Pending question */}
        {pendingQuestion && <HiderPendingCard pending={pendingQuestion} />}

        {/* Draw picker */}
        {draws.length > 0 && (
          <DrawPicker
            draw={draws[0]}
            queueLeft={draws.length}
            hand={hand}
            handLimit={handLimit}
            size={size}
            onOpenCard={setSelectedCardUid}
          />
        )}

        {/* Hand */}
        {draws.length === 0 && (
          <section className="hand-section">
            <div className="hand-head">
              <div>
                <h2>
                  Your hand <span className={overBy > 0 ? "over" : ""}>{hand.length}/{handLimit}</span>
                </h2>
                <p>
                  {timeTotal > 0
                    ? `+${timeTotal} min of time bonuses in hand${
                        timeBonuses.duplicateBonusMin > 0
                          ? ` (incl. +${timeBonuses.duplicateBonusMin} min from ${timeBonuses.duplicateCount === 1 ? "Duplicate" : `${timeBonuses.duplicateCount} Duplicates`} copying +${timeBonuses.maxTimeCardMin} min)`
                          : ""
                      }`
                    : "No time bonuses in hand yet"}{" "}
                  · Deck {deck.length} · Discard {discard.length}
                </p>
              </div>
              <span className="hand-deck-pill">
                <Layers size={13} /> {deck.length} left
              </span>
            </div>
            {hand.length === 0 ? (
              <div className="empty-hand">
                <span>🃏</span>
                <p>No cards yet. Every answered question deals you cards from the {config.mode === "expert" ? "Expert" : "hider"} deck.</p>
              </div>
            ) : (
              <div className="hand-grid">
                {hand.map((c) => {
                  const def = getCard(c.defId);
                  const accent = accentOf(def.kind);
                  return (
                    <div className={`hand-card-wrap ${accent}`} key={c.uid}>
                      <button type="button" className={`hand-card ${accent}`} onClick={() => setSelectedCardUid(c.uid)}>
                        <span className="hand-card-top">
                          <span className="hand-kind">{cardKindLabel(def)}</span>
                          {c.isCopy && <span className="copy-flag">COPY</span>}
                        </span>
                        <span className="hand-card-icon">{def.icon}</span>
                        <strong>{def.title}</strong>
                        <span className="hand-card-foot">{valueLine(c, size)}</span>
                      </button>
                      <button
                        type="button"
                        className="hand-trash"
                        title="Discard this card"
                        aria-label={`Discard ${def.title}`}
                        onClick={() => {
                          useGame.getState().discardHandCard(c.uid);
                          pushToast("info", "Card discarded", `${def.title} went to the discard pile.`);
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Active curses / effects */}
        {(activeCurses.length > 0 || flags.freeNextQuestion) && (
          <section className="curses-section">
            <div className="hand-head">
              <div>
                <h2>Active curses &amp; effects</h2>
                <p>
                  Bonus minutes banked: <strong>+{bonusMinutes} min</strong>. Only one curse that blocks questions or transit can run at once.
                </p>
              </div>
            </div>
            {flags.freeNextQuestion && (
              <div className="free-question-banner">
                <Sparkles size={15} />
                <span>
                  <strong>Next question is free.</strong> The next answered question draws the hider 0 cards.
                </span>
              </div>
            )}
            <div className="active-curse-list">
              {activeCurses.map((c) => {
                const remainingSec = c.expiresAtSec !== undefined ? c.expiresAtSec - nowSec : null;
                const expired = remainingSec !== null && remainingSec <= 0;
                const kindText =
                  c.special === "overflowing-chalice"
                    ? `${c.charges ?? 0} extra draw${(c.charges ?? 0) === 1 ? "" : "s"} left`
                    : c.expiresAtSec !== undefined
                      ? expired
                        ? "Time is up"
                        : `${formatShortDuration(remainingSec ?? 0)} left on the clock`
                      : c.special === "drained-brain"
                        ? "Lasts all round"
                        : c.special === "spotty-memory"
                          ? "Rerolls after each question"
                          : c.block !== "none"
                          ? "Blocking the seekers"
                          : "Rest of round";
                return (
                  <div className={`active-curse ${expired ? "expired" : ""} block-${c.block}`} key={c.id}>
                    <div className="active-curse-head">
                      <span className="active-curse-icon">{c.icon}</span>
                      <div>
                        <strong>{c.title}</strong>
                        <em>{kindText}</em>
                      </div>
                      <span className={`curse-block-tag ${c.block}`}>
                        {c.block === "questions" ? "No questions" : c.block === "transit" ? "No transit" : c.block === "both" ? "No questions / transit" : c.special === "overflowing-chalice" ? "Draw boost" : c.special === "pocketwatch" || c.special === "sandman" ? "Deck effect" : c.expiresAtSec ? "Timed" : "Ongoing"}
                      </span>
                    </div>
                    <p>{c.text}</p>
                    <div className="active-curse-actions">
                      {c.bonus && !c.bonus.claimed && (
                        <button type="button" className="mini-btn gold" onClick={() => claimCurseBonus(c.id)}>
                          <Trophy size={13} /> Claim +{c.bonus.minutes} min — {c.bonus.label}
                        </button>
                      )}
                      {c.bonus?.claimed && <span className="claimed-tag"><Check size={12} /> +{c.bonus.minutes} min claimed</span>}
                      {c.clearable && (
                        <button type="button" className="mini-btn" onClick={() => clearCurse(c.id)}>
                          <CheckCircle2 size={13} /> {expired ? "Dismiss" : c.special === "free-question" ? "Task done — clear curse" : "Clear curse"}
                        </button>
                      )}
                      {!c.clearable && !c.bonus && (
                        <span className="locked-tag">
                          <CircleDot size={11} /> Stays active{c.special === "spotty-memory" ? " — rerolls after each question" : ""}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {gameStarted && (phase === "seeking" || phase === "endgame") && draws.length === 0 && !pendingQuestion && (
          <section className="end-section">
            {playMode !== "play" && playMode !== "try" && (
              <button type="button" className="btn ghost wide back-to-seek" onClick={() => setRole("seeker")}>
                <Eye size={16} /> Back to Seeker view
              </button>
            )}
            <div className="end-row">
              <button type="button" className="btn dark" onClick={() => endRound("found")}>
                <Flag size={15} /> Seekers found me — end round
              </button>
              <button type="button" className="btn ghost" onClick={() => endRound("gaveup")}>
                Forfeit &amp; score
              </button>
            </div>
            <p className="end-note">
              Scoring adds the round clock, banked curse bonuses and every time bonus still in your hand at the end (unused Duplicates copy your best time bonus).
            </p>
          </section>
        )}
      </div>

      {selectedCard &&
        createPortal(
          <CardModal
            card={selectedCard}
            onClose={() => {
              setSelectedCardUid(null);
            }}
          />,
          document.body,
        )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pending question for the hider
// ---------------------------------------------------------------------------
function HiderPendingCard({ pending }: { pending: PendingQuestion }) {
  const config = useGame((s) => s.config)!;
  const board = useGame((s) => s.board)!;
  const hider = useGame((s) => s.hider);
  const hand = useGame((s) => s.hand);
  const busy = useGame((s) => s.busy);
  const answerPending = useGame((s) => s.answerPending);
  const vetoPending = useGame((s) => s.vetoPending);
  const randomizePending = useGame((s) => s.randomizePending);
  const playMode = config.playMode ?? "sandbox";
  const freeTryVeto = playMode === "try";

  const manual = pendingUsesManualInput(pending);
  const options = manual ? manualAnswerOptions(pending) : [];
  const [preview, setPreview] = useState<{ loading: boolean; error: string | null; data: AnswerComputation | null }>({
    loading: !manual,
    error: null,
    data: null,
  });
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    if (manual) {
      setPreview({ loading: false, error: null, data: null });
      return;
    }
    let cancelled = false;
    setPreview({ loading: true, error: null, data: null });
    computeAnswer(pending, {
      bounds: board.bounds,
      hider,
      units: config.units,
      mode: config.mode,
      size: config.size,
      stations: board.stations,
    })
      .then((data) => {
        if (!cancelled) setPreview({ loading: false, error: null, data });
      })
      .catch((err: unknown) => {
        if (!cancelled) setPreview({ loading: false, error: err instanceof Error ? err.message : "Couldn't check the map data.", data: null });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending.id, hider.lat, hider.lng, config.units, config.mode, config.size, board.bounds, board.stations, retryTick, manual]);

  const vetoCount = hand.filter((c) => getCard(c.defId).power === "veto").length;
  const randomizeCount = hand.filter((c) => getCard(c.defId).power === "randomize").length;
  const rewardText = preview.data
    ? (() => {
        const r = rewardFor(pending, config.mode, preview.data);
        return `This answer pays the hider: draw ${r.draw}, keep ${r.keep}.`;
      })()
    : null;
  const lines = rewardPreviewLines(config.mode, pending);
  const isBusy = busy !== null;

  return (
    <div className="pending-card hider-pending">
      <div className="pending-top">
        <span className="pending-kicker coral">
          <span className="waiting-dot" /> QUESTION FOR THE HIDER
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

      {manual ? (
        <div className="manual-answer">
          <div className="answer-reveal neutral">
            <span className="answer-kicker">{pending.kind === "photo" ? "YOUR PHOTO ANSWER" : "FIELD CHECK"}</span>
            <strong>{pending.kind === "photo" ? "Send a photo or say you can't" : "Check this on the ground"}</strong>
            <p>
              {pending.kind === "photo"
                ? `${pending.params.description ?? "Take the requested photo from your hiding spot."} The app can't generate the photo — confirm once you've sent it to the seekers.`
                : "The app can't work out this geographic answer from OpenStreetMap. Answer truthfully using your maps app and local knowledge; the board won't be auto-chopped."}
            </p>
            {pending.kind === "photo" && <span className="reward-preview">{lines.map((l) => `${l.label}: ${l.reward}`).join(" · ")}</span>}
          </div>
          <div className="answer-buttons">
            {options.map((opt, i) => (
              <button
                key={opt.value}
                type="button"
                className={`btn ${i === 0 ? "primary" : "ghost"} wide`}
                disabled={isBusy}
                onClick={async () => {
                  await answerPending(opt.value);
                }}
              >
                {isBusy && i === 0 ? <LoaderCircle size={16} className="spin" /> : i === 0 ? <Check size={16} /> : <X size={16} />}
                {busy ?? (playMode === "play" || playMode === "try" ? `${opt.label} · confirm & draw cards` : opt.label)}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
          {preview.loading && (
            <div className="answer-reveal loading">
              <LoaderCircle size={22} className="spin" />
              <strong>Checking your hiding spot…</strong>
              <p>Working out the honest answer from where you are right now.</p>
            </div>
          )}
          {preview.error && (
            <div className="answer-reveal error">
              <AlertTriangle size={20} />
              <strong>Couldn&apos;t work out the answer</strong>
              <p>{preview.error}</p>
              <button type="button" className="mini-btn" onClick={() => setRetryTick((t) => t + 1)}>
                <RefreshCw size={13} /> Try again
              </button>
            </div>
          )}
          {preview.data && (
            <div className={`answer-reveal ${preview.data.negative ? "negative" : "positive"}`}>
              <span className="answer-kicker">
                {playMode === "play" ? "SUGGESTED ANSWER — TELL THE SEEKERS, THEN CONFIRM" : playMode === "try" ? "AUTO ANSWER FROM YOUR LOCATION (TRY MODE)" : "TRUTHFUL ANSWER FROM YOUR LOCATION"}
              </span>
              <strong>{preview.data.label}</strong>
              <p>{preview.data.detail}</p>
              {preview.data.dataNote && <p className="answer-fine">{preview.data.dataNote}</p>}
              {rewardText && <span className="reward-preview">{rewardText}</span>}
            </div>
          )}
          <button
            type="button"
            className="btn primary wide"
            disabled={preview.loading || !!preview.error || isBusy}
            onClick={async () => {
              await answerPending();
            }}
          >
            {isBusy ? <LoaderCircle size={17} className="spin" /> : <Check size={17} />}
            {busy ??
              (playMode === "play"
                ? "Confirm I answered the seekers — chop board & draw cards"
                : playMode === "try"
                  ? `Confirm auto-answer & draw cards (+${config.size === "large" ? 20 : 10} min)`
                  : "Confirm answer — chop the board & draw cards")}
          </button>
        </>
      )}

      <div className="pending-tools">
        <button
          type="button"
          className="mini-btn"
          disabled={(!freeTryVeto && vetoCount === 0) || isBusy}
          onClick={() => vetoPending()}
          title={freeTryVeto ? "Try mode: free Veto — no card needed" : vetoCount === 0 ? "No Veto in hand" : "Refuse the question"}
        >
          🚫 Veto {freeTryVeto ? "· free" : vetoCount > 0 ? `(${vetoCount})` : ""}
        </button>
        <button
          type="button"
          className="mini-btn"
          disabled={(!freeTryVeto && randomizeCount === 0) || isBusy}
          onClick={() => randomizePending()}
          title={freeTryVeto ? "Try mode: free reroll — no card needed" : randomizeCount === 0 ? "No Randomize in hand" : "Replace with a random unasked question"}
        >
          🔀 Randomize {freeTryVeto ? "· free" : randomizeCount > 0 ? `(${randomizeCount})` : ""}
        </button>
      </div>
      <p className="pending-tip">
        {freeTryVeto
          ? "Try mode: Veto and reroll are always available and free — no card is needed or spent. The auto-answer applies only after you confirm it."
          : "Veto and Randomize are played instead of answering. A vetoed question earns no cards; a randomized one is replaced by a new random question from "}
        {!freeTryVeto && CATEGORY_META[pending.category].label}
        {!freeTryVeto && "."}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Reward draw picker
// ---------------------------------------------------------------------------
function DrawPicker({
  draw,
  queueLeft,
  hand,
  handLimit,
  size,
  onOpenCard,
}: {
  draw: PendingDraw;
  queueLeft: number;
  hand: HandCard[];
  handLimit: number;
  size: "small" | "medium" | "large";
  onOpenCard: (uid: string) => void;
}) {
  const keepDraw = useGame((s) => s.keepDraw);
  const discardHandCard = useGame((s) => s.discardHandCard);
  const pushToast = useGame((s) => s.pushToast);
  const [selected, setSelected] = useState<number[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [previewDefId, setPreviewDefId] = useState<string | null>(null);

  useEffect(() => {
    setSelected([]);
    setNote(null);
    setPreviewDefId(null);
  }, [draw.id]);

  const defs = draw.cards.map(getCard);
  const unlimited = !!draw.allowUnlimitedTimeBonuses;
  const required = Math.min(draw.keep, draw.cards.length);
  const capacity = Math.max(0, handLimit - hand.length);
  const timeSel = selected.filter((i) => defs[i]?.kind === "time").length;
  const otherSel = selected.length - timeSel;
  const usedKeep = unlimited ? (timeSel > 0 ? 1 : 0) + otherSel : selected.length;

  const validity = useMemo(() => {
    if (selected.length > capacity) return { ok: false, why: `Your hand only has room for ${capacity} more card${capacity === 1 ? "" : "s"}. Discard from your hand below or keep fewer cards.` };
    if (unlimited) {
      if (usedKeep > draw.keep) return { ok: false, why: `Too many cards. With ${draw.keep} keep slot${draw.keep === 1 ? "" : "s"}, time bonuses count as 1 card and you can add at most ${Math.max(0, draw.keep - 1)} other card${draw.keep - 1 === 1 ? "" : "s"}.` };
      return { ok: true, why: "" };
    }
    if (selected.length > required) return { ok: false, why: `You may keep up to ${required} of the ${draw.cards.length} drawn cards — or none at all.` };
    return { ok: true, why: "" };
  }, [selected, capacity, unlimited, usedKeep, draw.keep, required, draw.cards.length]);

  const toggle = (i: number) => {
    setNote(null);
    if (selected.includes(i)) {
      setSelected(selected.filter((x) => x !== i));
      return;
    }
    if (selected.length >= capacity) {
      setNote(`Your hand only has room for ${capacity} more card${capacity === 1 ? "" : "s"}. Discard from your hand below to make room, or keep fewer cards.`);
      return;
    }
    const next = [...selected, i];
    const nextTime = next.filter((x) => defs[x].kind === "time").length;
    const nextOther = next.length - nextTime;
    const nextUsed = unlimited ? (nextTime > 0 ? 1 : 0) + nextOther : next.length;
    if (unlimited) {
      if (nextUsed > draw.keep) {
        setNote(`That would use ${nextUsed} keep slots, but you only have ${draw.keep}. Time bonuses share one slot; other cards count individually.`);
        return;
      }
    } else if (next.length > required) {
      setNote(`Keep only ${required} card${required === 1 ? "" : "s"} — deselect one first.`);
      return;
    }
    setSelected(next);
  };

  return (
    <div className="draw-picker">
      <div className="draw-head">
        <div>
          <span className="draw-kicker">
            <Sparkles size={13} /> REWARD DRAW {draw.rewardTotal > 1 ? `· ${draw.rewardIndex} OF ${draw.rewardTotal}` : ""}
          </span>
          <h2>
            {unlimited ? `Keep up to ${draw.keep} cards · time bonuses share one slot` : `Keep up to ${required} of ${draw.cards.length}`}
          </h2>
          <p>
            From {draw.source}. Keep any number from 0 to {unlimited ? draw.keep : required} — the rest go to the discard pile.
            {queueLeft > 1 ? ` ${queueLeft - 1} more reward draw${queueLeft - 1 === 1 ? "" : "s"} queued after this one.` : ""}
          </p>
        </div>
        <span className="hand-deck-pill">
          <Layers size={13} /> {selected.length} picked
        </span>
      </div>

      {unlimited && (
        <div className="draw-rule">
          <Sparkles size={14} /> <strong>Curse of the Pocketwatch:</strong> keep as many time bonuses as you like — they count as 1 card kept. Other cards count one each.
        </div>
      )}
      {draw.allowedKeepKinds && (
        <div className="draw-rule">
          <ShieldAlert size={14} /> <strong>Curse of the Sandman:</strong> only time bonuses can be drawn for the rest of the round.
        </div>
      )}

      <p className="hold-tip">Tap a card to select it · press &amp; hold to view the full card.</p>
      <div className="drawn-grid">
        {draw.cards.map((id, i) => {
          const d = getCard(id);
          const accent = accentOf(d.kind);
          const on = selected.includes(i);
          return (
            <HoldButton
              key={`${id}-${i}`}
              className={`drawn-card ${accent} ${on ? "selected" : ""}`}
              onPress={() => toggle(i)}
              onLongPress={() => setPreviewDefId(id)}
              aria-pressed={on}
            >
              <span className="drawn-check">{on && <Check size={13} strokeWidth={3.5} />}</span>
              <span className="drawn-top">
                <span className="hand-kind">{cardKindLabel(d)}</span>
                <em>{sizeIndicator(d, size)}</em>
              </span>
              <span className="drawn-icon">{d.icon}</span>
              <strong>{d.title}</strong>
              <span className="drawn-text">{cardText(d, size)}</span>
            </HoldButton>
          );
        })}
      </div>
      {previewDefId && <CardPreviewModal defId={previewDefId} onClose={() => setPreviewDefId(null)} />}

      <div className="draw-keep-row">
        <div className="draw-count">
          <strong>
            {selected.length} selected
            {unlimited ? ` · ${usedKeep}/${draw.keep} keep slot${draw.keep === 1 ? "" : "s"} used` : ` of up to ${required}`}
          </strong>
          <span>
            Hand {hand.length}/{handLimit} · {capacity} free slot{capacity === 1 ? "" : "s"} · keeping 0 is allowed
          </span>
        </div>
        <button
          type="button"
          className="btn primary"
          disabled={!validity.ok}
          onClick={() => {
            const ok = keepDraw(draw.id, selected);
            if (!ok) setNote("Couldn't keep those cards. Check the keep count and hand limit.");
          }}
        >
          Keep {selected.length} card{selected.length === 1 ? "" : "s"} <ArrowRight size={16} />
        </button>
      </div>
      {!validity.ok && (validity.why || note) && (
        <div className="draw-note">
          <AlertTriangle size={14} /> {note ?? validity.why}
        </div>
      )}

      {capacity < required && hand.length > 0 && (
        <div className="quick-hand">
          <span className="quick-hand-label">Discard from your hand to make room for more cards:</span>
          <div className="quick-hand-list">
            {hand.map((c) => {
              const d = getCard(c.defId);
              return (
                <span key={c.uid} className={`quick-hand-chip ${accentOf(d.kind)}`}>
                  <button type="button" className="quick-hand-open" onClick={() => onOpenCard(c.uid)}>
                    {d.icon} {d.title}
                  </button>
                  <button
                    type="button"
                    className="quick-hand-x"
                    aria-label={`Discard ${d.title}`}
                    onClick={() => {
                      discardHandCard(c.uid);
                      pushToast("info", "Card discarded", `${d.title} went to the discard pile.`);
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </span>
              );
            })}
          </div>
        </div>
      )}
      {capacity === 0 && hand.length > 0 && capacity < required && (
        <p className="pending-tip">
          Tip: you can discard any card with the bin icon, then choose your reward cards.
        </p>
      )}
    </div>
  );
}

function sizeIndicator(def: ReturnType<typeof getCard>, size: "small" | "medium" | "large"): string {
  if (def.kind === "time") return `+${minutesValue(def, size)} min`;
  if (def.kind === "curse") return def.curse?.duration === "cleared" ? "Task" : def.curse?.duration === "timed" ? "Timed" : def.curse?.duration === "rest" ? "Rest of round" : "Instant";
  return cardKindLabel(def);
}
