import React, { useState, useRef, useEffect, useCallback } from "react";
import { Keyboard, Move, Music2, PowerOff, Ruler, Settings2, Volume2, VolumeX, Grip } from "lucide-react";
import Sheet from "../components/ui/Sheet";
import TouchpadCanvas from "../components/remote/TouchpadCanvas";
import RemoteTypeCard from "../components/remote/RemoteTypeCard";
import FileTransferCard from "../components/remote/FileTransferCard";
import PageRail from "../components/control/PageRail";
import ArrowKeypad from "../components/control/ArrowKeypad";
import ShortcutGrid from "../components/control/ShortcutGrid";
import MediaPanel from "../components/control/MediaPanel";
import SystemPanel from "../components/control/SystemPanel";
import { systemApi } from "../api";
import { wsClient } from "../hooks/useWebSocket";
import { useToast } from "../hooks/useToast";
import { haptic } from "../lib/haptics";
import { usePersistentHold } from "../hooks/useLongPress";
import { usePersistentState } from "../hooks/usePersistentState";

const ANGLE_SNAP_STORAGE_KEY = "gl_touchpad_angle_snap";

const MODES = [
  { id: "pad", label: "Trackpad", Icon: Move },
  { id: "keys", label: "Teclado", Icon: Keyboard },
  { id: "media", label: "Mídia", Icon: Music2 },
  { id: "system", label: "Sistema", Icon: Settings2 },
];
const MODE_IDS = MODES.map((m) => m.id);

function loadAngleSnapPreference() {
  try {
    const saved = window.localStorage.getItem(ANGLE_SNAP_STORAGE_KEY);
    if (saved === "0" || saved === "false") return false;
    return true;
  } catch {
    return true;
  }
}

/**
 * Tela de Controle do SyncRemote PC, organizada por modo (abas no topo):
 * - Trackpad: barra de ferramentas (setas, linha reta, som), superfície de movimento e barra de
 *   botões no formato de notebook (esquerdo · direito); Pg Up, rolagem e Pg Down ficam num trilho
 *   dentro da caixa do trackpad
 * - Teclado: digitação de texto, bloco de navegação e atalhos do Windows
 * - Mídia: reprodução, volume, rolagem de página e saída de vídeo
 * - Sistema: estado do PC, saída de áudio, arquivos e fechar janela
 */
export default function RemotePage({
  audio,
  remoteInfo,
  onCloseGameSoft,
  onOpenPower,
  pcOnline,
  sensitivity,
  onTouchpadModeChange,
}) {
  const toast = useToast();
  const [mode, setMode] = usePersistentState("gl_control_mode", "pad", (v) => MODE_IDS.includes(v));
  const [arrowsMode, setArrowsMode] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [typeFocusSignal, setTypeFocusSignal] = useState(0);
  const modeRef = useRef(mode);
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  const [angleSnapEnabled, setAngleSnapEnabled] = useState(loadAngleSnapPreference);
  const lastRightClickTimeRef = useRef(0);

  const isPad = mode === "pad";

  // Caixa de texto focada no PC (evento PC_TEXT_FOCUS do host): abre o teclado do celular.
  // No modo Teclado foca o campo já visível; nos demais abre o sheet de digitação.
  useEffect(() => {
    if (!pcOnline) return undefined;
    return wsClient.subscribeEvent(
      "PC_TEXT_FOCUS",
      (payload) => {
        if (!payload?.focused) return;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        haptic.tap();
        if (modeRef.current !== "keys") setKeyboardOpen(true);
        setTypeFocusSignal((n) => n + 1);
      },
      { replayLast: false }
    );
  }, [pcOnline]);

  // Trava a viewport (sem rolagem) apenas no modo Trackpad
  useEffect(() => {
    onTouchpadModeChange?.(isPad);
    return () => {
      onTouchpadModeChange?.(false);
    };
  }, [isPad, onTouchpadModeChange]);

  const toggleAngleSnap = useCallback(() => {
    haptic.tap();
    setAngleSnapEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(ANGLE_SNAP_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Silencioso
      }
      toast.show(next ? "Corretor de linha reta ativado" : "Corretor de linha reta desativado", "info");
      return next;
    });
  }, [toast]);

  const handleMouseClick = useCallback(
    async (button) => {
      if (!pcOnline) return;
      haptic.tap();
      if (wsClient.send({ action: "MOUSE_CLICK", button })) return;
      try {
        await systemApi.mouseClick(button);
      } catch {
        // Silencioso
      }
    },
    [pcOnline]
  );

  const handleMouseScroll = useCallback(
    async (delta) => {
      if (!pcOnline) return;
      if (wsClient.send({ action: "MOUSE_SCROLL", delta })) return;
      try {
        await systemApi.mouseScroll(delta);
      } catch {
        // Silencioso
      }
    },
    [pcOnline]
  );

  const handleSendKey = useCallback(
    async (key, label) => {
      if (!pcOnline) return;
      if (key === "enter") haptic.select();
      else haptic.tap();
      try {
        await systemApi.key(key);
        if (label) toast.show(label, "info");
      } catch {
        toast.show("Falha ao enviar tecla", "error");
      }
    },
    [pcOnline, toast]
  );

  const handleSendMedia = useCallback(
    async (action) => {
      if (!pcOnline) return;
      haptic.tap();
      try {
        await systemApi.media(action);
      } catch {
        toast.show("Falha ao controlar mídia", "error");
      }
    },
    [pcOnline, toast]
  );

  const leftMouseHold = usePersistentHold({
    enabled: Boolean(pcOnline),
    onDown: () => {
      if (!wsClient.send({ action: "MOUSE_DOWN", button: "left", repeat: false })) {
        systemApi.mouseDown("left", false).catch(() => {});
      }
    },
    onKeepAlive: () => {
      if (!wsClient.send({ action: "MOUSE_DOWN", button: "left", repeat: true })) {
        systemApi.mouseDown("left", true).catch(() => {});
      }
    },
    onUp: () => {
      if (!wsClient.send({ action: "MOUSE_UP", button: "left" })) {
        systemApi.mouseUp("left").catch(() => {});
      }
    },
    onFallbackClick: () => handleMouseClick("left"),
  });

  function handleRightClick(e) {
    e.preventDefault();
    const now = Date.now();
    if (now - lastRightClickTimeRef.current < 250) return;
    lastRightClickTimeRef.current = now;
    handleMouseClick("right");
  }

  return (
    <div className={`control-page${isPad ? " is-pad" : ""}`}>
      {!pcOnline && (
        <div className="notice-bar" role="status">
          <PowerOff size={17} aria-hidden="true" />
          <div className="notice-bar__text">
            <strong>PC desligado ou fora da rede</strong>
            <span>Os controles voltam assim que o PC se conectar.</span>
          </div>
          {onOpenPower && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                haptic.select();
                onOpenPower();
              }}
            >
              Ligar
            </button>
          )}
        </div>
      )}

      <div className="mode-tabs" role="tablist" aria-label="Modo de controle">
        {MODES.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={mode === id}
            className={`mode-tabs__item${mode === id ? " is-active" : ""}`}
            onClick={() => {
              if (mode === id) return;
              haptic.tap();
              setMode(id);
            }}
          >
            <Icon size={16} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {isPad && (
        <div className="pad-deck">
          <div className="pad-toolbar" role="toolbar" aria-label="Opções do trackpad">
            <button
              type="button"
              className={`tool-chip${arrowsMode ? " is-on" : ""}`}
              aria-pressed={arrowsMode}
              onClick={() => {
                haptic.select();
                setArrowsMode((v) => !v);
              }}
            >
              <Grip size={15} aria-hidden="true" />
              <span>Setas</span>
            </button>
            <button
              type="button"
              className={`tool-chip${angleSnapEnabled ? " is-on" : ""}`}
              aria-pressed={angleSnapEnabled}
              onClick={toggleAngleSnap}
              title="Corrige movimentos quase retos para linhas retas"
            >
              <Ruler size={15} aria-hidden="true" />
              <span>Linha reta</span>
            </button>
            <button
              type="button"
              className={`tool-chip${audio?.muted ? " is-on" : ""}`}
              aria-pressed={Boolean(audio?.muted)}
              disabled={!pcOnline}
              onClick={() => {
                haptic.tap();
                audio?.toggleMute?.();
              }}
            >
              {audio?.muted ? <VolumeX size={15} aria-hidden="true" /> : <Volume2 size={15} aria-hidden="true" />}
              <span>{audio?.muted ? "Sem som" : "Som"}</span>
            </button>
            <button
              type="button"
              className="tool-chip tool-chip--end"
              disabled={!pcOnline}
              onClick={() => {
                haptic.select();
                setKeyboardOpen(true);
              }}
              aria-label="Digitar no PC"
            >
              <Keyboard size={15} aria-hidden="true" />
              <span>Digitar</span>
            </button>
          </div>

          {arrowsMode ? (
            <div className="pad-arrows">
              <ArrowKeypad pcOnline={pcOnline} onSendKey={handleSendKey} />
            </div>
          ) : (
            <TouchpadCanvas sensitivity={sensitivity} angleSnapEnabled={angleSnapEnabled} pcOnline={pcOnline}>
              <PageRail disabled={!pcOnline} onScroll={handleMouseScroll} />
            </TouchpadCanvas>
          )}

          <div className="pad-buttons" role="group" aria-label="Botões do mouse">
            <button
              type="button"
              className={`pad-buttons__btn${leftMouseHold.holding ? " is-holding" : ""}`}
              disabled={!pcOnline}
              aria-label="Clique esquerdo (segure para arrastar)"
              {...leftMouseHold.handlers}
            >
              <span className="pad-buttons__label">Esquerdo</span>
              <small>{leftMouseHold.holding ? "Arrastando" : "Segure para arrastar"}</small>
            </button>
            <button
              type="button"
              className="pad-buttons__btn"
              disabled={!pcOnline}
              onClick={handleRightClick}
              onContextMenu={handleRightClick}
              aria-label="Clique direito"
            >
              <span className="pad-buttons__label">Direito</span>
              <small>Menu de contexto</small>
            </button>
          </div>
        </div>
      )}

      {mode === "keys" && (
        <div className="control-stack">
          <section className="control-block" aria-labelledby="type-title">
            <h3 id="type-title" className="control-block__title">
              Digitar no PC
            </h3>
            <RemoteTypeCard pcOnline={pcOnline} focusSignal={typeFocusSignal} />
          </section>
          <section className="control-block" aria-labelledby="nav-title">
            <h3 id="nav-title" className="control-block__title">
              Navegação
            </h3>
            <ArrowKeypad pcOnline={pcOnline} onSendKey={handleSendKey} />
          </section>
          <section className="control-block" aria-labelledby="shortcuts-title">
            <h3 id="shortcuts-title" className="control-block__title">
              Atalhos do Windows
            </h3>
            <ShortcutGrid pcOnline={pcOnline} onSendKey={handleSendKey} onCloseWindow={onCloseGameSoft} />
          </section>
        </div>
      )}

      {mode === "media" && (
        <MediaPanel
          pcOnline={pcOnline}
          audio={audio}
          remoteInfo={remoteInfo}
          onSendMedia={handleSendMedia}
          onScrollStep={handleMouseScroll}
        />
      )}

      {mode === "system" && (
        <SystemPanel
          pcOnline={pcOnline}
          audio={audio}
          remoteInfo={remoteInfo}
          onOpenFiles={() => setFilesOpen(true)}
          onCloseWindow={onCloseGameSoft}
        />
      )}

      <Sheet
        open={keyboardOpen}
        onClose={() => setKeyboardOpen(false)}
        title="Digitar no computador"
        subtitle="Envie texto ou acione teclas rápidas"
      >
        <RemoteTypeCard pcOnline={pcOnline} autoFocus focusSignal={typeFocusSignal} />
      </Sheet>

      <Sheet
        open={filesOpen}
        onClose={() => setFilesOpen(false)}
        title="Enviar arquivos para o PC"
        subtitle="Selecione um ou vários arquivos do celular"
      >
        <FileTransferCard pcOnline={pcOnline} />
      </Sheet>
    </div>
  );
}
