import { answerOptionsPreview } from "../data/questions";
import type { PendingQuestion } from "../types";

/** Preview of the possible hider answers for a question (e.g. Higher / Lower / Equal). */
export default function AnswerOptions({
  pending,
  adminSeekerName,
}: {
  pending: Pick<PendingQuestion, "kind" | "label" | "params">;
  adminSeekerName?: string | null;
}) {
  const options = answerOptionsPreview(pending, { adminSeekerName });
  if (!options.length) return null;
  return (
    <div className="answer-options-preview">
      <span className="answer-options-label">Possible answers</span>
      <div className="answer-options-list">
        {options.map((opt, i) => (
          <div className={`answer-option ${opt.tone}`} key={`${opt.label}-${i}`}>
            <strong>{opt.label}</strong>
            <span>{opt.hint}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
