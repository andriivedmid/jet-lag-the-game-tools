import { Navigation } from "lucide-react";

export default function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <div className={`logo ${compact ? "compact" : ""}`}>
      <span className="logo-mark">
        <Navigation size={compact ? 15 : 17} strokeWidth={2.8} />
      </span>
      <span className="logo-text">
        <strong>
          HIDE<span>+</span>SEEK
        </strong>
        {!compact && <em>BOARD CHOP</em>}
      </span>
    </div>
  );
}
