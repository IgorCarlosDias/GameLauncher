import React, { useState } from "react";
import {
  Send,
  Delete,
  Space,
  CornerDownLeft,
  Keyboard,
} from "lucide-react";
import { systemApi } from "../../api";
import { haptic } from "../../lib/haptics";
import { useToast } from "../../hooks/useToast";
import { usePersistentHold } from "../../hooks/useLongPress";

export default function RemoteTypeCard({ pcOnline }) {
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
      await systemApi.key(key);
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
      await systemApi.typeText(keyboardText, submitEnter);
      setKeyboardText("");
      toast.show(submitEnter ? "Texto enviado com Enter" : "Texto digitado", "success");
    } catch {
      toast.show("Falha ao enviar texto", "error");
    } finally {
      setSendingKey(false);
    }
  }

  return (
    <section className="remote-card remote-card--type" aria-label="Digitação Remota">
      <div className="remote-card-header">
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <Keyboard size={18} className="text-secondary" />
          <h3>Digitar no Computador</h3>
        </div>
      </div>
      <form onSubmit={(e) => handleSendText(e, false)} className="remote-type-form">
        <input
          type="text"
          className="field__input"
          placeholder="Digite texto, pesquisa ou senha..."
          value={keyboardText}
          onChange={(e) => setKeyboardText(e.target.value)}
          disabled={!pcOnline}
        />
        <div className="remote-type-actions">
          <button
            type="submit"
            className="btn btn-secondary"
            disabled={!keyboardText || sendingKey || !pcOnline}
          >
            Digitar
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={(e) => handleSendText(e, true)}
            disabled={!keyboardText || sendingKey || !pcOnline}
          >
            <Send size={16} />
            <span>Enviar ↵</span>
          </button>
        </div>
      </form>

      <div className="shortcut-buttons-grid mt-2">
        <button
          type="button"
          className={`btn btn-secondary btn-sm ${backspaceHold.holding ? "is-holding" : ""}`}
          {...backspaceHold.handlers}
          disabled={!pcOnline}
          title="Backspace (Segure para apagar continuamente)"
        >
          <Delete size={15} /> <span>Apagar</span>
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => handleKey("space", "Espaço")}
          disabled={!pcOnline}
        >
          <Space size={15} /> <span>Espaço</span>
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => handleKey("tab", "Tab")}
          disabled={!pcOnline}
        >
          <span>Tab</span>
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => handleKey("enter", "Enter")}
          disabled={!pcOnline}
        >
          <CornerDownLeft size={15} /> <span>Enter</span>
        </button>
      </div>
    </section>
  );
}
