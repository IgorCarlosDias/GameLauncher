import { useCallback, useEffect, useState } from "react";
import { settingsApi } from "../api";
import {
  normalizeTouchpadSensitivity,
  TOUCHPAD_SENSITIVITY_DEFAULT,
} from "../lib/touchpadSensitivity";

const DEFAULTS = {
  touchpadSensitivity: TOUCHPAD_SENSITIVITY_DEFAULT,
  shutdownTimerSec: 30,
};

function fromAutomation(auto) {
  return {
    touchpadSensitivity: normalizeTouchpadSensitivity(auto?.touchpadSensitivity),
    shutdownTimerSec: Number(auto?.shutdownTimerSec) || DEFAULTS.shutdownTimerSec,
  };
}

/** Preferências de automação configuradas no servidor (sensibilidade, timer de desligamento…). */
export function useAutomationSettings({ enabled }) {
  const [settings, setSettings] = useState(DEFAULTS);

  const reload = useCallback(async () => {
    try {
      const res = await settingsApi.get();
      const auto = res?.automation;
      if (!auto) return;
      setSettings(fromAutomation(auto));
    } catch {
      // Mantém os valores atuais se o servidor estiver inacessível.
    }
  }, []);

  /**
   * Chamado após salvar em Configurações: aplica o snapshot devolvido pelo PC na hora
   * (antes o Controle só relia ao reconectar, então o slider parecia não ter efeito).
   */
  const applySaved = useCallback(
    (auto) => {
      if (auto && typeof auto === "object") {
        setSettings(fromAutomation(auto));
      } else {
        reload();
      }
    },
    [reload]
  );

  useEffect(() => {
    if (enabled) reload();
  }, [enabled, reload]);

  return { ...settings, reload, applySaved };
}
