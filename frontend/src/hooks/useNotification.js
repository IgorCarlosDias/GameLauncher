import { useCallback, useEffect, useRef, useState } from "react";

const AUTO_DISMISS_MS = 4200;
const LEAVE_ANIMATION_MS = 170; // igual à animação gl-notif-out

/** Estado da notificação esférica (início/término de jogo) com auto-dismiss e animação de saída. */
export function useNotification() {
  const [notification, setNotification] = useState(null);
  const [isLeaving, setIsLeaving] = useState(false);
  const leaveTimerRef = useRef(null);

  const show = useCallback((data) => {
    if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
    setIsLeaving(false);
    setNotification({ ...data, key: Date.now() });
  }, []);

  const dismiss = useCallback(() => {
    if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
    setIsLeaving(true);
    leaveTimerRef.current = setTimeout(() => {
      setNotification(null);
      setIsLeaving(false);
    }, LEAVE_ANIMATION_MS);
  }, []);

  useEffect(() => {
    if (!notification) return undefined;
    const timer = setTimeout(dismiss, AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [notification, dismiss]);

  useEffect(() => () => leaveTimerRef.current && clearTimeout(leaveTimerRef.current), []);

  return { notification, isLeaving, show, dismiss };
}
