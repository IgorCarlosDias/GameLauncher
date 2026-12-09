import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Info, XCircle } from "lucide-react";
import { ToastContext } from "./toastContext";

const ICONS = {
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  error: XCircle,
};

const DURATION_MS = 2600;
const LEAVE_MS = 160; // igual à animação gl-toast-out

/** Aviso compacto e fixo (não desloca o layout), com entrada e saída curtas. */
export function ToastProvider({ children }) {
  const [toast, setToast] = useState(null);
  const timerRef = useRef(null);
  const leaveTimerRef = useRef(null);

  const hide = useCallback(() => {
    clearTimeout(timerRef.current);
    clearTimeout(leaveTimerRef.current);
    setToast((prev) => (prev ? { ...prev, leaving: true } : prev));
    leaveTimerRef.current = setTimeout(() => setToast(null), LEAVE_MS);
  }, []);

  const show = useCallback(
    (message, type = "info") => {
      clearTimeout(timerRef.current);
      clearTimeout(leaveTimerRef.current);
      setToast({ message, type, key: Date.now(), leaving: false });
      timerRef.current = setTimeout(hide, DURATION_MS);
    },
    [hide]
  );

  useEffect(
    () => () => {
      clearTimeout(timerRef.current);
      clearTimeout(leaveTimerRef.current);
    },
    []
  );

  const value = useMemo(() => ({ show, hide }), [show, hide]);
  const Icon = toast ? ICONS[toast.type] || Info : null;

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toast && (
        <div className="toast-viewport" role="status" aria-live="polite">
          <div key={toast.key} className={`toast toast--${toast.type}${toast.leaving ? " is-leaving" : ""}`}>
            <Icon size={15} aria-hidden="true" />
            <span>{toast.message}</span>
          </div>
        </div>
      )}
    </ToastContext.Provider>
  );
}
