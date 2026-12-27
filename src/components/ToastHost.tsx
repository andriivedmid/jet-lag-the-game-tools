import { useEffect } from "react";
import { AlertTriangle, CheckCircle2, Dices, Info, X, XCircle } from "lucide-react";
import { useGame } from "../store";
import type { Toast } from "../types";

function ToastCard({ toast }: { toast: Toast }) {
  const dismiss = useGame((s) => s.dismissToast);
  useEffect(() => {
    const ms = toast.kind === "dice" ? 5200 : 4200;
    const timer = setTimeout(() => dismiss(toast.id), ms);
    return () => clearTimeout(timer);
  }, [toast.id, toast.kind, dismiss]);

  const Icon =
    toast.kind === "success" ? CheckCircle2 : toast.kind === "error" ? XCircle : toast.kind === "dice" ? Dices : Info;
  return (
    <div className={`toast ${toast.kind}`} role="status">
      <span className="toast-icon">
        <Icon size={toast.kind === "dice" ? 20 : 17} />
      </span>
      <div className="toast-body">
        <strong>{toast.title}</strong>
        {toast.message && <p>{toast.message}</p>}
      </div>
      <button type="button" className="toast-close" onClick={() => dismiss(toast.id)} aria-label="Dismiss">
        <X size={14} />
      </button>
    </div>
  );
}

export default function ToastHost() {
  const toasts = useGame((s) => s.toasts);
  return (
    <div className="toast-host" aria-live="polite">
      {toasts.map((t) => (
        <ToastCard key={t.id} toast={t} />
      ))}
    </div>
  );
}
