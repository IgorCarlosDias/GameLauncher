import React, { useState } from "react";
import { Send, Delete, Space, CornerDownLeft } from "lucide-react";
import { systemApi } from "../../api";
import { wsClient } from "../../hooks/useWebSocket";
import { haptic } from "../../lib/haptics";
import { useToast } from "../../hooks/useToast";
import { usePersistentHold } from "../../hooks/useLongPress";

/**
 * Conteúdo de digitação remota sob demanda (renderizado no Modal/Bottom-Sheet do Touchpad).
 * Preserva 100% da lógica de envio de texto, Enter e Backspace contínuo (hold).
 */
export default function RemoteTypeCard({ pcOnline, autoFocus = false }) {
  const toast = useToast();
  const [keyboardText, setKeyboardText] = useState("");
  const [sendingKey, setSendingKey] = useState(false);

  async function handleKey(key, label) {
    if (key === "enter") {
      haptic.select();
    } else {
      haptic.tap();
    }
    try {
      if (!wsClient.send({ action: "KEY", key, mode: "press" })) {
        await systemApi.key(key);
      }
      if (label) toast.show(label, "info");
    } catch {
      toast.show("Falha ao enviar tecla", "error");
    }
  }

  const backspaceHold = usePersistentHold({
    enabled: Boolean(pcOnline),
    onDown: () => {
      systemApi.keyDown("backspace", false).catch(() => {
        toast.show("Falha ao enviar tecla", "error");
      });
    },
    onKeepAlive: () => {
      systemApi.keyDown("backspace", true).catch(() => {});
    },
    onUp: () => {
      systemApi.keyUp("backspace").catch(() => {});
    },
    onFallbackClick: () => handleKey("backspace", "Backspace"),
  });

  async function handleSendText(e, submitEnter = false) {
    if (e) e.preventDefault();
    if (!keyboardText) return;
    haptic.confirm();
    setSendingKey(true);
    try {
      if (!wsClient.send({ action: "TYPE_TEXT", text: keyboardText, submitEnter })) {
        await systemApi.typeText(keyboardText, submitEnter);
      }
      setKeyboardText("");
      toast.show(submitEnter ? "Texto enviado com Enter" : "Texto digitado", "success");
    } catch {
      toast.show("Falha ao enviar texto", "error");
    } finally {
      setSendingKey(false);
    }
  }

  return (
    <div className="remote-keyboard-panel" aria-label="Digitação Remota">
      <form onSubmit={(e) => handleSendText(e, false)} className="remote-type-form">
        <input
          type="text"
          className="field__input remote-type-input"
          placeholder="Digite texto, pesquisa ou senha..."
          value={keyboardText}
          onChange={(e) => setKeyboardText(e.target.value)}
          disabled={!pcOnline}
          autoFocus={autoFocus}
        />
        <div className="remote-type-actions">
          <button
            type="submit"
            className="btn btn-input-soft"
            disabled={!keyboardText || sendingKey || !pcOnline}
          >
            Digitar
          </button>
          <button
            type="button"
            className="btn btn-input"
            onClick={(e) => handleSendText(e, true)}
            disabled={!keyboardText || sendingKey || !pcOnline}
          >
            <Send size={15} />
            <span>Enviar ↵</span>
          </button>
        </div>
      </form>

      <div className="remote-quick-keys">
        <span className="field__label">Teclas rápidas</span>
        <div className="shortcut-buttons-grid shortcut-buttons-grid--4">
          <button
            type="button"
            className={`btn btn-input-soft btn-sm ${backspaceHold.holding ? "is-holding" : ""}`}
            {...backspaceHold.handlers}
            disabled={!pcOnline}
            title="Backspace (Segure para apagar continuamente)"
          >
            <Delete size={15} /> <span>Apagar</span>
          </button>
          <button
            type="button"
            className="btn btn-input-soft btn-sm"
            onClick={() => handleKey("space", "Espaço")}
            disabled={!pcOnline}
          >
            <Space size={15} /> <span>Espaço</span>
          </button>
          <button
            type="button"
            className="btn btn-input-soft btn-sm"
            onClick={() => handleKey("tab", "Tab")}
            disabled={!pcOnline}
          >
            <span>Tab</span>
          </button>
          <button
            type="button"
            className="btn btn-input-soft btn-sm"
            onClick={() => handleKey("enter", "Enter")}
            disabled={!pcOnline}
          >
            <CornerDownLeft size={15} /> <span>Enter</span>
          </button>
        </div>
      </div>
    </div>
  );
}
