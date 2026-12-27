import { useEffect, useState } from "react";
import { Check, Clock, Copy, Crown, Flag, RotateCcw, Sparkles, Trophy, X } from "lucide-react";
import { useGame } from "../store";
import { getCard, minutesValue, timeBonusSummary } from "../data/cards";
import { SIZE_META, formatClock, formatShortDuration } from "../lib/geo";

export default function EndModal() {
  const open = useGame((s) => s.endModalOpen);
  const result = useGame((s) => s.lastResult);
  const leaderboard = useGame((s) => s.leaderboard);
  const resetToSetup = useGame((s) => s.resetToSetup);
  const closeEndModal = useGame((s) => s.closeEndModal);
  const pushToast = useGame((s) => s.pushToast);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeEndModal();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closeEndModal]);

  if (!open || !result) return null;

  const sorted = [...leaderboard].sort((a, b) => b.totalSec - a.totalSec);
  const rank = sorted.findIndex((r) => r.id === result.id) + 1;
  const isBest = rank === 1 && sorted.length > 1;
  const timeCards = result.hand.filter((c) => getCard(c.defId).kind === "time");
  const duplicateCards = result.hand.filter((c) => {
    const d = getCard(c.defId);
    return d.kind === "powerup" && d.power === "duplicate";
  });
  // Non-time cards left in hand. Unused Duplicates are deliberately not here: they copy the
  // highest time bonus in hand and are counted in the time-bonus row/chips.
  const curseHand = result.hand.filter((c) => {
    const d = getCard(c.defId);
    return d.kind === "curse" || (d.kind === "powerup" && d.power !== "duplicate");
  });
  const timeBonuses = timeBonusSummary(result.hand, result.size);

  const shareText = `I hid for ${formatClock(result.totalSec)} in ${result.mode === "expert" ? "Expert Mode" : "Standard"} Hide + Seek (${SIZE_META[result.size].name} board, ${result.placeLabel.split(",")[0]}) — ${formatShortDuration(result.baseSec)} on the clock + ${result.curseBonusMin + timeBonuses.totalMin} bonus minutes. ${result.hiderName} vs ${result.seekerName}.`;

  return (
    <div className="modal-backdrop end-backdrop" onMouseDown={(e) => e.target === e.currentTarget && closeEndModal()}>
      <div className="end-modal" role="dialog" aria-modal="true" aria-label="Round result">
        <div className="end-burst" aria-hidden="true">
          <i className="b1" />
          <i className="b2" />
          <i className="b3" />
          <i className="b4" />
          <i className="b5" />
        </div>
        <button type="button" className="modal-close" onClick={closeEndModal} aria-label="Close result">
          <X size={18} />
        </button>

        <span className="end-kicker">
          <Flag size={14} /> ROUND COMPLETE · {result.mode === "expert" ? "EXPERT MODE" : "STANDARD"} · {SIZE_META[result.size].name.toUpperCase()}
        </span>
        <p className="end-lead">
          {result.seekerName} {result.reason === "found" ? "found" : "outlasted"} <strong>{result.hiderName}</strong> in {result.placeLabel.split(",")[0]}.
        </p>
        <div className="end-total">
          <span>{result.hiderName} hid for</span>
          <strong className="mono">{formatClock(result.totalSec)}</strong>
          <em>{isBest ? "🏆 New best hide!" : `#${rank} on your leaderboard`}</em>
        </div>

        <div className="end-breakdown">
          <div className="breakdown-row">
            <span>
              <Clock size={15} /> Clock time
            </span>
            <strong className="mono">{formatClock(result.baseSec)}</strong>
          </div>
          <div className="breakdown-row">
            <span>
              <Sparkles size={15} /> Curse bonuses banked
            </span>
            <strong className="mono">+{result.curseBonusMin} min</strong>
          </div>
          <div className="breakdown-row">
            <span>
              <Trophy size={15} /> Time bonuses still in hand
            </span>
            <strong className="mono">+{timeBonuses.totalMin} min</strong>
          </div>
        </div>

        {(timeCards.length > 0 || duplicateCards.length > 0) && (
          <div className="end-hand">
            <span className="end-hand-label">Time bonuses counted at the end</span>
            <div className="end-hand-chips">
              {timeCards.map((c, i) => {
                const d = getCard(c.defId);
                return (
                  <span className="end-chip gold" key={`time-${i}`}>
                    {d.icon} +{minutesValue(d, result.size)} min{c.isCopy ? " · copy" : ""}
                  </span>
                );
              })}
              {duplicateCards.map((c, i) => (
                <span className="end-chip gold" key={`dup-${i}`}>
                  {getCard(c.defId).icon} Duplicate → +{timeBonuses.maxTimeCardMin} min · copies best time bonus
                </span>
              ))}
            </div>
          </div>
        )}
        {curseHand.length > 0 && (
          <p className="end-note">
            Left in hand but not counted as time: {curseHand.map((c) => getCard(c.defId).title).join(", ")}.
          </p>
        )}

        <div className="end-actions">
          <button type="button" className="btn primary big" onClick={resetToSetup}>
            <RotateCcw size={17} /> Play again
          </button>
          <button
            type="button"
            className="btn ghost"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(shareText);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              } catch {
                pushToast("info", "Result", shareText);
              }
            }}
          >
            {copied ? <Check size={16} /> : <Copy size={16} />} {copied ? "Copied!" : "Copy result"}
          </button>
          <button type="button" className="btn ghost" onClick={closeEndModal}>
            View final board
          </button>
        </div>
      </div>
    </div>
  );
}
