import React, { useState, useRef, useEffect, useCallback } from "react";
import { ArrowLeft, Keyboard, ShieldAlert } from "lucide-react";
import Sheet from "../components/ui/Sheet";
import TouchpadCanvas from "../components/remote/TouchpadCanvas";
import RemoteRockerCarousel from "../components/remote/RemoteRockerCarousel";
import RemoteControls from "../components/remote/RemoteControls";
import RemoteTypeCard from "../components/remote/RemoteTypeCard";
import FileTransferCard from "../components/remote/FileTransferCard";
import { systemApi } from "../api";
import { wsClient } from "../hooks/useWebSocket";
import { useToast } from "../hooks/useToast";
import { haptic } from "../lib/haptics";
import { usePersistentHold } from "../hooks/useLongPress";

const ANGLE_SNAP_STORAGE_KEY = "gl_touchpad_angle_snap";

function loadAngleSnapPreference() {
  try {
    const saved = window.localStorage.getItem(ANGLE_SNAP_STORAGE_KEY);
    if (saved === "0" || saved === "false") return false;
    return true;
  } catch {
    return true;
  }
}

function LeftClickMouseIcon() {
  return (
    <svg
      width="17"
      height="21"
      viewBox="0 0 24 30"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="2" width="18" height="26" rx="8" />
      <line x1="12" y1="2" x2="12" y2="12" />
      <line x1="3" y1="12" x2="21" y2="12" />
      <path d="M3 10C3 5.58 6.58 2 11 2h1v10H3V10Z" fill="currentColor" stroke="none" />
    </svg>
  );
}

function RightClickMouseIcon() {
  return (
    <svg
      width="17"
      height="21"
      viewBox="0 0 24 30"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="2" width="18" height="26" rx="8" />
      <line x1="12" y1="2" x2="12" y2="12" />
      <line x1="3" y1="12" x2="21" y2="12" />
      <path d="M12 2h1c4.42 0 8 3.58 8 8v2h-9V2Z" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * Tela de Controle Remoto / Touchpad estilo LG Magic Remote:
 * - Carrossel superior de 4 páginas (VOL/PG Rockers, Mídia, Atalhos PC 4×2, Telemetria) + 4 pontos
 * - Grande superfície de Touchpad escura com Mudo (topo-esquerdo), D-Pad toggle (base-esquerda)
 *   e roda vertical de rolagem LG (borda direita)
 * - 3 pills escuros na base (Clique Esquerdo c/ arrastar, Teclado, Clique Direito)
 * - Acesso completo ao painel "Sistema & Teclas" (RemoteControls)
 */
export default function RemotePage({
  audio,
  remoteInfo,
  onCloseGameSoft,
  onOpenPower,
  pcOnline,
  sensitivity = 2.1,
  onTouchpadModeChange,
  compactMode = false,
  inDrawer = false,
}) {
  const toast = useToast();
  const [view, setView] = useState("touchpad"); // 'touchpad' | 'system'
  const [rockerSlide, setRockerSlide] = useState(0);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [angleSnapEnabled, setAngleSnapEnabled] = useState(loadAngleSnapPreference);
  const lastRightClickTimeRef = useRef(0);

  const isTouchpad = view === "touchpad";

  // Trava viewport na altura útil (Zero Scroll) quando renderizado como página dedicada (fora do Drawer)
  useEffect(() => {
    if (inDrawer) return undefined;
    onTouchpadModeChange?.(isTouchpad);
    return () => {
      onTouchpadModeChange?.(false);
    };
  }, [inDrawer, isTouchpad, onTouchpadModeChange]);

  const toggleAngleSnap = useCallback(() => {
    haptic.tap();
    setAngleSnapEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(ANGLE_SNAP_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Silencioso
      }
      toast.show(
        next ? "Corretor de linha reta ativado" : "Corretor de linha reta desativado",
        "info"
      );
      return next;
    });
  }, [toast]);

  const handleMouseClick = useCallback(
    async (button) => {
      if (!pcOnline) return;
      haptic.tap();
      if (wsClient.send({ action: "MOUSE_CLICK", button })) {
        return;
      }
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
      if (wsClient.send({ action: "MOUSE_SCROLL", delta })) {
        return;
      }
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
    async (action, label) => {
      if (!pcOnline) return;
      haptic.tap();
      try {
        await systemApi.media(action);
        if (label) toast.show(label, "info");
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
    <div className={`remote-page-container${isTouchpad ? " is-touchpad" : ""}`}>
      {!pcOnline && (
        <div className="offline-warning-card">
          <ShieldAlert size={17} aria-hidden="true" />
          <div className="offline-warning-card__text">
            <strong>Computador offline</strong>
            <p>Toque no botão vermelho de energia para ligar o PC via Wake-on-LAN.</p>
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

      {!isTouchpad ? (
        <div className="remote-system-view">
          <div className="remote-system-header">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                haptic.tap();
                setView("touchpad");
              }}
            >
              <ArrowLeft size={15} aria-hidden="true" />
              <span>Voltar ao Touchpad</span>
            </button>
            <h2 className="remote-system-header__title">Sistema &amp; Teclas</h2>
          </div>

          <RemoteControls
            audio={audio}
            remoteInfo={remoteInfo}
            onCloseGameSoft={onCloseGameSoft}
            onOpenFiles={() => setFilesOpen(true)}
            pcOnline={pcOnline}
          />
        </div>
      ) : (
        <div className={`lg-touchpad-screen${compactMode ? " is-compact" : ""}`}>
          {/* 1. Painel Superior em Carrossel (oculto no modo compacto/meio-painel para priorizar o Touchpad) */}
          {!compactMode && (
            <RemoteRockerCarousel
              activeSlide={rockerSlide}
              onSlideChange={setRockerSlide}
              pcOnline={pcOnline}
              audio={audio}
              remoteInfo={remoteInfo}
              angleSnapEnabled={angleSnapEnabled}
              onToggleAngleSnap={toggleAngleSnap}
              onOpenKeyboard={() => setKeyboardOpen(true)}
              onOpenFiles={() => setFilesOpen(true)}
              onOpenSystemControls={() => setView("system")}
              onSendKey={handleSendKey}
              onSendMedia={handleSendMedia}
              onScrollStep={handleMouseScroll}
              onCloseGameSoft={onCloseGameSoft}
            />
          )}

          {/* 2. Grande Superfície Escura do Touchpad (Mudo + D-Pad Toggle + Barra de Rolagem LG) */}
          <div className="touchpad-fullscreen-wrapper lg-touchpad-wrapper">
            <TouchpadCanvas
              sensitivity={sensitivity}
              angleSnapEnabled={angleSnapEnabled}
              pcOnline={pcOnline}
              muted={audio?.muted}
              onToggleMute={audio?.toggleMute}
              onScroll={handleMouseScroll}
              onSendKey={handleSendKey}
            />
          </div>

          {/* 3. Três Pills Escuros Inferiores (Clique Esquerdo/Arrastar · Teclado · Clique Direito) */}
          <div className="lg-mouse-pills" role="group" aria-label="Botões do Mouse e Teclado">
            <button
              type="button"
              className={`lg-mouse-pill${leftMouseHold.holding ? " is-holding" : ""}`}
              disabled={!pcOnline}
              aria-label="Botão esquerdo do mouse (segure para arrastar)"
              title="Clique Esquerdo (segure para arrastar)"
              {...leftMouseHold.handlers}
            >
              <LeftClickMouseIcon />
              <span>Esquerdo</span>
            </button>

            <button
              type="button"
              className="lg-mouse-pill lg-mouse-pill--center"
              disabled={!pcOnline}
              onClick={() => {
                haptic.select();
                setKeyboardOpen(true);
              }}
              aria-label="Abrir teclado remoto"
              title="Digitar no PC"
            >
              <Keyboard size={19} strokeWidth={1.9} aria-hidden="true" />
              <span>Teclado</span>
            </button>

            <button
              type="button"
              className="lg-mouse-pill"
              disabled={!pcOnline}
              onClick={handleRightClick}
              onContextMenu={handleRightClick}
              aria-label="Botão direito do mouse"
              title="Clique Direito"
            >
              <RightClickMouseIcon />
              <span>Direito</span>
            </button>
          </div>
        </div>
      )}

      {/* Teclado Sob Demanda em Bottom-Sheet */}
      <Sheet
        open={keyboardOpen}
        onClose={() => setKeyboardOpen(false)}
        title="Digitar no Computador"
        subtitle="Envie texto ou acione teclas rápidas"
      >
        <RemoteTypeCard pcOnline={pcOnline} autoFocus />
      </Sheet>

      {/* Transferência de Arquivos (Celular -> Servidor) */}
      <Sheet
        open={filesOpen}
        onClose={() => setFilesOpen(false)}
        title="Enviar Arquivos para o PC"
        subtitle="Selecione um ou vários arquivos para enviar ao servidor"
      >
        <FileTransferCard pcOnline={pcOnline} />
      </Sheet>
    </div>
  );
}
