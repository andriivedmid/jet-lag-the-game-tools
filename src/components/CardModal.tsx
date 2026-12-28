import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Dices,
  Layers,
  Repeat2,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { cardCostText, cardKindLabel, cardText, getCard, sizedAt } from "../data/cards";
import { CATEGORY_META } from "../data/questions";
import { categoriesFor, handLimitOf, useGame } from "../store";
import type { Category, HandCard } from "../types";
import HoldButton from "./HoldButton";

function cardAccent(kind: string): string {
  return kind === "time" ? "gold" : kind === "powerup" ? "sky" : "coral";
}

function bigValue(card: HandCard, size: "small" | "medium" | "large"): string {
  const def = getCard(card.defId);
  if (def.kind === "time") return `+${sizedAt(def, def.minutes, size)} min`;
  if (def.power === "move") return `${sizedAt(def, def.values?.[0] as [number, number, number] | undefined, size, 10)} min`;
  return "";
}

export default function CardModal({ card, onClose }: { card: HandCard; onClose: () => void }) {
  const config = useGame((s) => s.config)!;
  const hand = useGame((s) => s.hand);
  const pendingQuestion = useGame((s) => s.pendingQuestion);
  const draws = useGame((s) => s.draws);
  const phase = useGame((s) => s.phase);
  const discardHandCard = useGame((s) => s.discardHandCard);
  const playExpand = useGame((s) => s.playExpand);
  const playDiscardDraw = useGame((s) => s.playDiscardDraw);
  const playDuplicate = useGame((s) => s.playDuplicate);
  const playMove = useGame((s) => s.playMove);
  const castCurse = useGame((s) => s.castCurse);
  const pushToast = useGame((s) => s.pushToast);

  const def = getCard(card.defId);
  const size = config.size;
  const [step, setStep] = useState<"idle" | "cost" | "duplicate" | "ban" | "confirm">("idle");
  const [selected, setSelected] = useState<string[]>([]);
  const [banCategory, setBanCategory] = useState<Category | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /** Card definition shown in the read-only full-card preview (opened by long-pressing a picker card). */
  const [previewDefId, setPreviewDefId] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const others = useMemo(() => hand.filter((c) => c.uid !== card.uid), [hand, card.uid]);
  const overLimit = hand.length > handLimitOf({ flags: useGame.getState().flags });
  const kindLabel = cardKindLabel(def);
  const text = cardText(def, size);
  const costText = cardCostText(def, size);
  const accent = cardAccent(def.kind);

  if (def.kind === "time") {
    return (
      <Shell onClose={onClose} accent={accent}>
        <CardFace card={card} def={def} kindLabel={kindLabel} text={text} costText={null} accent={accent} size={size} />
        <div className="modal-actions">
          <h3>Time Bonus</h3>
          <p className="modal-lead">
            Worth <strong>+{bigValue(card, size).replace("+", "")}</strong> at the end of the round — but only if it is still in your hand.
            Discard it if you need hand space, or feed it to a curse.
          </p>
          <div className="modal-btn-col">
            <button
              type="button"
              className="btn danger wide"
              onClick={() => {
                discardHandCard(card.uid);
                pushToast("info", "Time bonus discarded", `+${bigValue(card, size).replace("+", "")} will not count at the end of the round.`);
                onClose();
              }}
            >
              <Trash2 size={16} /> Discard this card
            </button>
            <button type="button" className="btn ghost wide" onClick={onClose}>
              Keep it in hand
            </button>
          </div>
        </div>
      </Shell>
    );
  }

  if (def.kind === "powerup") {
    const power = def.power;
    const blockReason = (() => {
      if (power === "move") {
        if (phase !== "seeking") return "Move can only be played while the round clock is running.";
        if (pendingQuestion) return "Answer the open question before playing Move.";
        if (draws.length > 0) return "Finish the reward draw before playing Move.";
      }
      if (power === "veto" || power === "randomize") {
        return "Play this from the hider's question card while a question is waiting for an answer.";
      }
      if (power === "discard-draw") {
        const n = def.powerDraw?.discard ?? 0;
        if (others.length < n) return `You need ${n} other card${n > 1 ? "s" : ""} in hand to pay for this.`;
      }
      if (power === "duplicate" && others.filter((c) => getCard(c.defId).power !== "duplicate").length === 0) {
        return "You need another card in hand to copy.";
      }
      return null;
    })();
    return (
      <Shell onClose={onClose} accent={accent}>
        <CardFace card={card} def={def} kindLabel={kindLabel} text={text} costText={null} accent={accent} size={size} />
        <div className="modal-actions">
          <h3>{kindLabel}</h3>
          {step === "idle" && (
            <>
              <p className="modal-lead">{powerLead(def.id, size)}</p>
              {card.isCopy && (
                <div className="modal-note copy">
                  <Sparkles size={14} /> This card is a copy. It stays a copy in your hand.
                </div>
              )}
              {blockReason && (
                <div className="modal-note warn">
                  <AlertTriangle size={14} /> {blockReason}
                </div>
              )}
              <div className="modal-btn-col">
                {power === "duplicate" && (
                  <button type="button" className="btn primary wide" disabled={!!blockReason} onClick={() => setStep("duplicate")}>
                    <Layers size={16} /> Copy another card in hand
                  </button>
                )}
                {power === "discard-draw" && (
                  <button type="button" className="btn primary wide" disabled={!!blockReason} onClick={() => { setStep("cost"); setSelected([]); }}>
                    <Repeat2 size={16} /> Discard {def.powerDraw?.discard} &amp; draw {def.powerDraw?.draw}
                  </button>
                )}
                {power === "expand" && (
                  <button
                    type="button"
                    className="btn primary wide"
                    disabled={!!blockReason}
                    onClick={() => {
                      const ok = playExpand(card.uid);
                      if (ok) onClose();
                    }}
                  >
                    <Layers size={16} /> Play — draw 1 &amp; expand hand
                  </button>
                )}
                {power === "veto" && (
                  <button type="button" className="btn primary wide" disabled onClick={() => undefined}>
                    <Repeat2 size={16} /> Use while a question is pending
                  </button>
                )}
                {power === "randomize" && (
                  <button type="button" className="btn primary wide" disabled onClick={() => undefined}>
                    <Repeat2 size={16} /> Use while a question is pending
                  </button>
                )}
                {power === "move" && (
                  <button
                    type="button"
                    className="btn primary wide"
                    disabled={!!blockReason}
                    onClick={() => {
                      const ok = playMove(card.uid);
                      if (ok) onClose();
                    }}
                  >
                    <ArrowRight size={16} /> Play Move
                  </button>
                )}
                <button type="button" className="btn danger ghost wide" onClick={() => { discardHandCard(card.uid); onClose(); }}>
                  <Trash2 size={15} /> Discard power-up
                </button>
              </div>
            </>
          )}

          {step === "cost" && power === "discard-draw" && (
            <>
              <p className="modal-lead">
                Choose <strong>{def.powerDraw?.discard}</strong> other card{def.powerDraw?.discard === 1 ? "" : "s"} to discard. You&apos;ll then draw{" "}
                <strong>{def.powerDraw?.draw}</strong> fresh cards straight into your hand.
              </p>
              <HandPicker
                cards={others}
                selected={selected}
                max={def.powerDraw?.discard ?? 1}
                size={size}
                onToggle={(uid) => toggleSelected(uid, setSelected, def.powerDraw?.discard ?? 1)}
              />
              <div className="modal-btn-row">
                <button type="button" className="btn ghost" onClick={() => setStep("idle")}>Back</button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={selected.length !== (def.powerDraw?.discard ?? 1)}
                  onClick={() => {
                    const ok = playDiscardDraw(card.uid, selected);
                    if (ok) onClose();
                  }}
                >
                  Discard {def.powerDraw?.discard} &amp; draw {def.powerDraw?.draw}
                </button>
              </div>
            </>
          )}

          {step === "duplicate" && (
            <>
              <p className="modal-lead">Pick any other card in your hand. Your Duplicate becomes a copy of it; the original stays.</p>
              <p className="hold-tip">Hold a card to view the full card · tap to copy it.</p>
              <div className="hand-picker-grid">
                {others
                  .filter((c) => getCard(c.defId).power !== "duplicate")
                  .map((c) => {
                    const d = getCard(c.defId);
                    return (
                      <HoldButton
                        key={c.uid}
                        className={`pick-card ${cardAccent(d.kind)}`}
                        onPress={() => {
                          const ok = playDuplicate(card.uid, c.uid);
                          if (ok) onClose();
                        }}
                        onLongPress={() => setPreviewDefId(c.defId)}
                      >
                        <span className="pick-card-icon">{d.icon}</span>
                        <strong>{d.title}</strong>
                        <em>{bigValue(c, size) || cardKindLabel(d)}</em>
                        {c.isCopy && <span className="copy-flag">already a copy</span>}
                      </HoldButton>
                    );
                  })}
              </div>
              {others.filter((c) => getCard(c.defId).power !== "duplicate").length === 0 && (
                <div className="modal-note warn">
                  <AlertTriangle size={14} /> You have no other card to copy. Discard something or keep this until you do.
                </div>
              )}
              <div className="modal-btn-row">
                <button type="button" className="btn ghost" onClick={() => setStep("idle")}>Back</button>
              </div>
              {previewDefId && <CardPreviewModal defId={previewDefId} onClose={() => setPreviewDefId(null)} />}
            </>
          )}
        </div>
      </Shell>
    );
  }

  // ----- Curse ---------------------------------------------------------------
  const cost = def.cost ?? { kind: "none" as const };
  const info = def.curse!;
  const isDrained = info.special === "drained-brain";
  const needsPicker = cost.kind === "discard" || cost.kind === "discard-kind";
  const pickCount = cost.kind === "discard" ? cost.n : cost.kind === "discard-kind" ? 1 : 0;
  const eligible = others.filter((c) => {
    if (cost.kind === "discard-kind") return getCard(c.defId).kind === cost.cardKind;
    return true;
  });
  const autoDiscard =
    cost.kind === "discard-hand"
      ? others
      : cost.kind === "discard-non-time"
        ? others.filter((c) => getCard(c.defId).kind !== "time")
        : [];
  const cats = categoriesFor(config.mode, config.size);
  const blockNow = useGame.getState().activeCurses.find((c) => c.block !== "none");
  const blockConflict = info.block !== "none" && blockNow && blockNow.defId !== def.id;
  const notEnoughCost =
    (cost.kind === "discard" && others.length < cost.n) ||
    (cost.kind === "discard-kind" && eligible.length === 0);

  return (
    <Shell onClose={onClose} accent={accent}>
      <CardFace card={card} def={def} kindLabel={kindLabel} text={text} costText={costText} accent={accent} size={size} />
      <div className="modal-actions">
        <h3>Cast {def.title}</h3>
        {costText && (
          <div className="cost-box">
            <span>Casting cost</span>
            <strong>{costText}</strong>
          </div>
        )}
        <p className="modal-lead">{curseLead(def.id, size)}</p>

        {blockConflict && (
          <div className="modal-note warn">
            <AlertTriangle size={14} /> <strong>{blockNow!.title}</strong> is already blocking the seekers. Clear it first.
          </div>
        )}
        {notEnoughCost && (
          <div className="modal-note warn">
            <AlertTriangle size={14} /> You don&apos;t have the cards to pay this casting cost right now.
          </div>
        )}

        {step === "idle" && (
          <div className="modal-btn-col">
            {cost.kind === "roll" ? (
              <button
                type="button"
                className="btn primary wide"
                disabled={!!blockConflict}
                onClick={() => {
                  const res = castCurse(card.uid, {});
                  if (!res.ok) setNote(res.error);
                  else onClose();
                }}
              >
                <Dices size={17} /> Roll the die
              </button>
            ) : (
              <button
                type="button"
                className="btn primary wide"
                disabled={!!blockConflict || notEnoughCost}
                onClick={() => {
                  setNote(null);
                  if (needsPicker) {
                    setSelected([]);
                    setStep("cost");
                  } else if (isDrained) {
                    setStep("ban");
                  } else {
                    setStep("confirm");
                  }
                }}
              >
                {needsPicker ? `Choose ${pickCount} card${pickCount === 1 ? "" : "s"} to discard` : isDrained ? "Choose a category to ban" : "Cast curse"}
              </button>
            )}
            <button type="button" className="btn danger ghost wide" onClick={() => { discardHandCard(card.uid); onClose(); }}>
              <Trash2 size={15} /> Discard curse
            </button>
          </div>
        )}

        {step === "cost" && needsPicker && (
          <>
            <p className="modal-lead">
              {cost.kind === "discard"
                ? `Discard ${cost.n} other card${cost.n === 1 ? "" : "s"} as the casting cost.`
                : `Discard one ${cost.cardKind === "time" ? "time bonus" : "power-up"} as the casting cost.`}
            </p>
            <HandPicker
              cards={eligible}
              selected={selected}
              max={pickCount}
              size={size}
              onToggle={(uid) => toggleSelected(uid, setSelected, pickCount)}
            />
            {note && <div className="modal-note warn"><AlertTriangle size={14} /> {note}</div>}
            <div className="modal-btn-row">
              <button type="button" className="btn ghost" onClick={() => { setStep("idle"); setNote(null); }}>Back</button>
              <button
                type="button"
                className="btn primary"
                disabled={selected.length !== pickCount}
                onClick={() => {
                  if (isDrained) {
                    setBanCategory(null);
                    setStep("ban");
                  } else {
                    setStep("confirm");
                  }
                }}
              >
                Next <ArrowRight size={15} />
              </button>
            </div>
          </>
        )}

        {step === "ban" && isDrained && (
          <>
            <p className="modal-lead">
              Pick a category to ban for the rest of the round. You can&apos;t ban the category of a question that&apos;s currently waiting for an answer.
            </p>
            <div className="cat-pick-grid">
              {cats.map((cat) => {
                const blockedByPending = pendingQuestion?.category === cat;
                return (
                  <button
                    type="button"
                    key={cat}
                    className={`cat-pick ${banCategory === cat ? "selected" : ""}`}
                    disabled={blockedByPending}
                    onClick={() => setBanCategory(cat)}
                    title={blockedByPending ? "A question from this category is waiting for an answer" : undefined}
                  >
                    <span>{CATEGORY_META[cat].icon}</span>
                    {CATEGORY_META[cat].label}
                    {banCategory === cat && <Check size={14} strokeWidth={3} />}
                  </button>
                );
              })}
            </div>
            {note && <div className="modal-note warn"><AlertTriangle size={14} /> {note}</div>}
            <div className="modal-btn-row">
              <button type="button" className="btn ghost" onClick={() => setStep(needsPicker ? "cost" : "idle")}>Back</button>
              <button
                type="button"
                className="btn primary"
                disabled={!banCategory}
                onClick={() => {
                  const res = castCurse(card.uid, { costCards: selected, banCategory: banCategory! });
                  if (!res.ok) {
                    setNote(res.error);
                    if (res.error.toLowerCase().includes("ban")) setStep(needsPicker ? "cost" : "idle");
                  } else onClose();
                }}
              >
                <Sparkles size={16} /> Cast curse
              </button>
            </div>
          </>
        )}

        {step === "confirm" && (
          <>
            {autoDiscard.length > 0 ? (
              <>
                <p className="modal-lead">
                  These cards will be discarded with {def.title}:
                </p>
                <div className="auto-discard-list">
                  {autoDiscard.map((c) => {
                    const d = getCard(c.defId);
                    return (
                      <span key={c.uid} className={`auto-discard-chip ${cardAccent(d.kind)}`}>
                        {d.icon} {d.title}
                      </span>
                    );
                  })}
                </div>
              </>
            ) : needsPicker ? (
              <p className="modal-lead">
                Cost paid: {selected.map((u) => getCard(others.find((c) => c.uid === u)?.defId ?? "time-1").title).join(", ")}.
              </p>
            ) : cost.kind === "manual" ? (
              <div className="modal-note info">
                <AlertTriangle size={14} /> Table ruling: confirm with the seekers that the cost above is met. The app takes your word for it.
              </div>
            ) : cost.kind === "reduce-hand" ? (
              <div className="modal-note info">
                <AlertTriangle size={14} /> Your hand limit will drop from {handLimitOf({ flags: useGame.getState().flags })} to{" "}
                {Math.max(1, handLimitOf({ flags: useGame.getState().flags }) - (cost.kind === "reduce-hand" ? cost.by : 0))}. Discard down if you&apos;re over.
              </div>
            ) : null}
            {note && <div className="modal-note warn"><AlertTriangle size={14} /> {note}</div>}
            <div className="modal-btn-row">
              <button type="button" className="btn ghost" onClick={() => setStep(isDrained ? "ban" : needsPicker ? "cost" : "idle")}>Back</button>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  const res = castCurse(card.uid, { costCards: selected, banCategory: banCategory ?? undefined });
                  if (!res.ok) setNote(res.error);
                  else onClose();
                }}
              >
                <Sparkles size={16} /> {cost.kind === "manual" ? "Cost met — cast curse" : "Cast curse"}
              </button>
            </div>
          </>
        )}
      </div>
    </Shell>
  );
}

function Shell({ children, onClose, accent }: { children: React.ReactNode; onClose: () => void; accent: string }) {
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`card-modal ${accent}`} role="dialog" aria-modal="true">
        <button type="button" className="modal-close" onClick={onClose} aria-label="Close card">
          <X size={18} />
        </button>
        {children}
      </div>
    </div>
  );
}

function CardFace({
  card,
  def,
  kindLabel,
  text,
  costText,
  accent,
  size,
}: {
  card: HandCard;
  def: ReturnType<typeof getCard>;
  kindLabel: string;
  text: string;
  costText: string | null;
  accent: string;
  size: "small" | "medium" | "large";
}) {
  const val = bigValue(card, size);
  return (
    <div className={`card-face-large ${accent}`}>
      <div className="card-face-top">
        <span className="card-kind-tag">{kindLabel}</span>
        {card.isCopy && <span className="card-copy-tag">COPY</span>}
      </div>
      <div className="card-face-icon">{def.icon}</div>
      <h2>{def.title}</h2>
      {val && <div className="card-face-value">{val}</div>}
      <p>{text}</p>
      {costText && (
        <div className="card-face-cost">
          <strong>CASTING COST</strong>
          {costText}
        </div>
      )}
      <div className="card-face-brand">HIDE + SEEK · BOARD CHOP</div>
    </div>
  );
}

function HandPicker({
  cards,
  selected,
  max,
  size,
  onToggle,
}: {
  cards: HandCard[];
  selected: string[];
  max: number;
  size: "small" | "medium" | "large";
  onToggle: (uid: string) => void;
}) {
  const [previewDefId, setPreviewDefId] = useState<string | null>(null);
  if (!cards.length) {
    return <div className="modal-note warn"><AlertTriangle size={14} /> No eligible cards in your hand.</div>;
  }
  return (
    <>
      <p className="hold-tip">Tap to select · hold to view the full card.</p>
      <div className="hand-picker-grid">
        {cards.map((c) => {
          const d = getCard(c.defId);
          const on = selected.includes(c.uid);
          const accent = cardAccent(d.kind);
          // At the selection limit taps are ignored, but long-press still opens the full card.
          const maxed = !on && selected.length >= max;
          return (
            <HoldButton
              key={c.uid}
              className={`pick-card ${accent} ${on ? "selected" : ""} ${maxed ? "maxed" : ""}`}
              onPress={() => {
                if (!maxed) onToggle(c.uid);
              }}
              onLongPress={() => setPreviewDefId(c.defId)}
              aria-disabled={maxed || undefined}
            >
              <span className="pick-card-check">{on && <Check size={13} strokeWidth={3.5} />}</span>
              <span className="pick-card-icon">{d.icon}</span>
              <strong>{d.title}</strong>
              <em>{bigValue(c, size) || cardKindLabel(d)}</em>
            </HoldButton>
          );
        })}
      </div>
      {previewDefId && <CardPreviewModal defId={previewDefId} onClose={() => setPreviewDefId(null)} />}
    </>
  );
}

/** Read-only full-card view opened by long-pressing a card in a selection grid. */
export function CardPreviewModal({ defId, onClose }: { defId: string; onClose: () => void }) {
  const size = useGame((s) => s.config?.size ?? "small");
  const def = getCard(defId);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Capture phase: close only the preview, not the underlying card modal.
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const card: HandCard = { uid: `preview-${defId}`, defId };
  const kindLabel = cardKindLabel(def);
  const text = cardText(def, size);
  const costText = def.kind === "curse" ? cardCostText(def, size) : null;
  return createPortal(
    <div
      className="modal-backdrop card-preview-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className={`card-preview-modal ${cardAccent(def.kind)}`} role="dialog" aria-modal="true" aria-label={`${def.title} full card`}>
        <button type="button" className="modal-close" onClick={onClose} aria-label="Close full card">
          <X size={18} />
        </button>
        <CardFace card={card} def={def} kindLabel={kindLabel} text={text} costText={costText} accent={cardAccent(def.kind)} size={size} />
        <p className="card-preview-tip">Full card · tap outside to close</p>
      </div>
    </div>,
    document.body,
  );
}

function toggleSelected(uid: string, setSelected: React.Dispatch<React.SetStateAction<string[]>>, max: number) {
  setSelected((cur) => {
    if (cur.includes(uid)) return cur.filter((u) => u !== uid);
    if (cur.length >= max) {
      return max === 1 ? [uid] : [...cur.slice(1), uid];
    }
    return [...cur, uid];
  });
}

function powerLead(id: string, size: "small" | "medium" | "large"): string {
  switch (id) {
    case "power-duplicate":
      return "Turn this card into a copy of another card in your hand for the rest of the round. Unused at the end, it copies your highest time bonus.";
    case "power-discard1":
    case "power-discard2":
      return "Trade unwanted cards for fresh draws straight from the deck. The new cards go directly into your hand.";
    case "power-expand":
      return "Draw one card and permanently raise your hand limit by 1 for this round.";
    case "power-move":
      return `Discard your hand and relocate. The clock pauses, the seekers freeze, and the board resets once you place a new hideout. Real-world Move time: ${sizedAt(getCard("power-move"), getCard("power-move").values?.[0] as [number, number, number], size, 10)} minutes.`;
    default:
      return "";
  }
}

function curseLead(id: string, size: "small" | "medium" | "large"): string {
  const def = getCard(id);
  if (!def.curse) return "";
  if (def.cost?.kind === "roll") {
    return `${cardText(def, size)} Roll one die first: ${def.cost.safe === "even" ? "if it's even, the curse fizzles and is discarded." : "if it's a 5 or 6, the curse fizzles and is discarded."} The roll is random right here in the app.`;
  }
  if (def.cost?.kind === "manual") {
    return `${cardText(def, size)} The casting cost is checked by the players on the ground — confirm you've met it before casting.`;
  }
  if (def.curse.bonus) {
    return `${cardText(def, size)} If the bonus condition happens, claim +${def.curse.bonus[{ small: 0, medium: 1, large: 2 }[size]]} minutes from your active curses list.`;
  }
  return cardText(def, size);
}
