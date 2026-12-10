import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { settingsApi } from "../api";
import {
  getTouchpadSensitivity,
  isTouchpadSensitivityPending,
  markTouchpadSensitivitySynced,
  setTouchpadSensitivity,
  subscribeTouchpadSensitivity,
} from "../lib/touchpadSensitivity";

const DEFAULT_SHUTDOWN_TIMER_SEC = 30;
const SENSITIVITY_SYNC_DELAY_MS = 450;

/**
 * Preferências de automação. A sensibilidade do touchpad mora no aparelho (store + localStorage,
 * vale na hora); o PC guarda uma cópia, enviada em patch isolado alguns ms após o slider parar.
 */
export function useAutomationSettings({ enabled }) {
  const [shutdownTimerSec, setShutdownTimerSec] = useState(DEFAULT_SHUTDOWN_TIMER_SEC);
  const touchpadSensitivity = useSyncExternalStore(subscribeTouchpadSensitivity, getTouchpadSensitivity);

  const applyAutomation = useCallback((auto) => {
    setShutdownTimerSec(Number(auto?.shutdownTimerSec) || DEFAULT_SHUTDOWN_TIMER_SEC);
    // Alteração local ainda não enviada ao PC tem prioridade sobre o valor antigo do servidor.
    if (auto && auto.touchpadSensitivity !== undefined && !isTouchpadSensitivityPending()) {
      setTouchpadSensitivity(auto.touchpadSensitivity, { fromHost: true });
    }
  }, []);

  const reload = useCallback(async () => {
    try {
      const res = await settingsApi.get();
      if (res?.automation) applyAutomation(res.automation);
    } catch {
      // Mantém os valores atuais se o servidor estiver inacessível.
    }
  }, [applyAutomation]);

  /** Chamado após salvar em Configurações: aplica o snapshot devolvido pelo PC na hora. */
  const applySaved = useCallback(
    (auto) => {
      if (auto && typeof auto === "object") {
        markTouchpadSensitivitySynced();
        applyAutomation(auto);
      } else {
        reload();
      }
    },
    [applyAutomation, reload]
  );

  useEffect(() => {
    if (enabled) reload();
  }, [enabled, reload]);

  // Envia ao PC a sensibilidade alterada no aparelho (também ao reconectar com pendência).
  useEffect(() => {
    if (!enabled || !isTouchpadSensitivityPending()) return undefined;
    const value = touchpadSensitivity;
    const timer = setTimeout(() => {
      settingsApi
        .updateAutomation({ touchpadSensitivity: value })
        .then((res) => {
          if (res?.success && getTouchpadSensitivity() === value) markTouchpadSensitivitySynced();
        })
        .catch(() => {
          // Continua pendente; tenta de novo na próxima mudança ou reconexão.
        });
    }, SENSITIVITY_SYNC_DELAY_MS);
    return () => clearTimeout(timer);
  }, [enabled, touchpadSensitivity]);

  return { touchpadSensitivity, shutdownTimerSec, reload, applySaved };
}
