import {
  ArrowLeftRight,
  BarChart3,
  Gamepad2,
  Home,
  Monitor,
  Settings,
  Volume2,
  XSquare,
} from "lucide-react";
import Sheet from "../ui/Sheet";
import QuickBar from "./QuickBar";
import { systemApi } from "../../api";
import { haptic } from "../../lib/haptics";

const NAV_DESTINATIONS = [
  { id: "library", label: "Início & Biblioteca", desc: "Atalhos e catálogo", Icon: Home },
  { id: "remote", label: "Touchpad & Controle", desc: "Mouse, teclado e mídia", Icon: Gamepad2 },
  { id: "stats", label: "Desempenho & Tempo", desc: "Telemetria e histórico", Icon: BarChart3 },
  { id: "settings", label: "Ajustes", desc: "Rede, Steam e APK", Icon: Settings },
];

/**
 * Modal "Multitarefa" acionado pelo botão direito da barra inferior:
 * reúne atalhos de janela do Windows (Alt+Tab, Desktop, Alt+F4),
 * jogos ativos, volume mestre e acesso direto às abas do SyncRemote PC.
 */
export default function MultitaskSheet({
  open,
  onClose,
  page,
  onNavigate,
  pc,
  audio,
  activeGames = [],
  onSoftCloseGame,
  toast,
}) {
  async function sendShortcut(key, label) {
    if (!pc.online) return;
    haptic.tap();
    try {
      await systemApi.key(key);
      if (label) toast?.show(label, "info");
    } catch {
      toast?.show("Falha ao enviar atalho ao PC", "error");
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Multitarefa"
      subtitle="Alternar janelas no PC e navegar no app"
    >
      {/* 1. Atalhos de Janelas do PC */}
      <div className="sheet-section">
        <div className="sheet-section__label">Janelas do Computador</div>
        <div className="multitask-pc-row">
          <button
            type="button"
            className="btn btn-nav-soft"
            disabled={!pc.online}
            onClick={() => sendShortcut("alttab", "Alt + Tab enviado")}
          >
            <ArrowLeftRight size={15} aria-hidden="true" />
            <span>Alt + Tab</span>
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!pc.online}
            onClick={() => sendShortcut("wind", "Área de Trabalho (Win + D)")}
          >
            <Monitor size={15} aria-hidden="true" />
            <span>Desktop</span>
          </button>
          <button
            type="button"
            className="btn btn-danger-soft"
            disabled={!pc.online}
            onClick={() => {
              haptic.heavy();
              onSoftCloseGame?.(activeGames[0]);
              onClose();
            }}
          >
            <XSquare size={15} aria-hidden="true" />
            <span>Alt + F4</span>
          </button>
        </div>
      </div>

      {/* 2. Jogos em Execução */}
      {activeGames.length > 0 && (
        <div className="sheet-section">
          <div className="sheet-section__label">Em Execução Agora</div>
          <div className="multitask-running-list">
            {activeGames.map((game) => (
              <div key={game.id} className="multitask-running-item">
                <div className="multitask-running-item__info">
                  <span className="live-dot" aria-hidden="true" />
                  <strong className="truncate">{game.name}</strong>
                </div>
                <button
                  type="button"
                  className="btn btn-danger-soft btn-sm"
                  onClick={() => {
                    haptic.heavy();
                    onSoftCloseGame?.(game);
                    onClose();
                  }}
                >
                  Fechar
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 3. Volume Rápido do PC */}
      <div className="sheet-section">
        <div className="sheet-section__label">
          <Volume2 size={13} aria-hidden="true" /> Volume do PC
        </div>
        <div className="multitask-volume-card">
          <QuickBar pc={pc} audio={audio} compact />
        </div>
      </div>

      {/* 4. Navegação do Aplicativo */}
      <div className="sheet-section">
        <div className="sheet-section__label">Telas do SyncRemote PC</div>
        <div className="multitask-nav-grid">
          {NAV_DESTINATIONS.map(({ id, label, desc, Icon }) => {
            const active = page === id;
            return (
              <button
                key={id}
                type="button"
                className={`multitask-nav-tile${active ? " is-active" : ""}`}
                onClick={() => {
                  haptic.tap();
                  onNavigate(id);
                  onClose();
                }}
              >
                <span className="multitask-nav-tile__icon">
                  <Icon size={18} aria-hidden="true" />
                </span>
                <span className="multitask-nav-tile__text">
                  <strong>{label}</strong>
                  <small>{desc}</small>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </Sheet>
  );
}
