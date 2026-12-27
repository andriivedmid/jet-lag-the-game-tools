import { answerOptionsPreview } from "../data/questions";
import type { PendingQuestion } from "../types";

/** Preview of the possible hider answers for a question (e.g. Higher / Lower / Equal). */
export default function AnswerOptions({
  pending,
  adminSeekerName,
  areaColors,
}: {
  pending: Pick<PendingQuestion, "kind" | "label" | "params">;
  adminSeekerName?: string | null;
  areaColors?: Record<string, string>;
}) {
  const options = answerOptionsPreview(pending, { adminSeekerName });
  if (!options.length) return null;
  return (
    <div className="answer-options-preview">
      <span className="answer-options-label">Possible answers</span>
      <div className="answer-options-list">
        {options.map((opt, i) => {
          const color = areaColors?.[opt.label];
          return (
            <div className={`answer-option ${opt.tone}`} key={`${opt.label}-${i}`}>
              <strong>
                {color && <i className="answer-option-swatch" style={{ background: color }} />}
                {opt.label}
              </strong>
              <span>{opt.hint}</span>
            </div>
          );
        })}
      </div>
      {areaColors && Object.keys(areaColors).length > 0 && <span className="answer-options-foot">Shaded areas on the map show where each answer is true.</span>}
    </div>
  );
}
