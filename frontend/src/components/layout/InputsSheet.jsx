import {
  ArrowDownToLine,
  Check,
  Columns2,
  Copy,
  Headphones,
  Monitor,
  RefreshCw,
  Speaker,
  Tv,
  Wifi,
} from "lucide-react";
import Sheet from "../ui/Sheet";
import { SERVER_HOST } from "../../api";
import { haptic } from "../../lib/haptics";

const DISPLAY_OPTIONS = [
  { id: "internal", label: "Tela do PC", desc: "Somente monitor principal", Icon: Monitor },
  { id: "external", label: "TV / Segunda Tela", desc: "Somente tela externa", Icon: Tv },
  { id: "extend", label: "Estender", desc: "Área de trabalho estendida", Icon: Columns2 },
  { id: "clone", label: "Duplicar", desc: "Espelhar nas duas telas", Icon: Copy },
];

function AudioIcon({ name = "" }) {
  const lower = name.toLowerCase();
  if (lower.includes("tv") || lower.includes("hdmi") || lower.includes("lg") || lower.includes("samsung")) {
    return <Tv size={16} aria-hidden="true" />;
  }
  if (lower.includes("headset") || lower.includes("fone") || lower.includes("headphone")) {
    return <Headphones size={16} aria-hidden="true" />;
  }
  return <Speaker size={16} aria-hidden="true" />;
}

/**
 * Sheet "Tela, áudio e conexão", aberto pelo nome do PC no cabeçalho e pelo painel do PC:
 * permite alternar projeção de vídeo, saída de áudio e gerenciar rede/IP/Tailscale.
 */
export default function InputsSheet({
  open,
  onClose,
  pc,
  remoteInfo,
  audio,
  onOpenConnection,
  onRefreshLibrary,
  refreshing,
  appUpdate,
}) {
  const host = pc.info?.serverIp || SERVER_HOST || "Não configurado";
  const devices = audio?.devices || [];
  const { displayMode, switching, switchDisplay } = remoteInfo || {};

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Tela, áudio e conexão"
      subtitle={`${pc.online ? "PC Online" : "PC Offline"} · ${host}`}
    >
      {/* 1. Status de Rede / Host */}
      <div className={`power-status-banner power-status-banner--${pc.online ? "online" : "offline"}`}>
        <div className="power-status-banner__left">
          <span className="power-status-banner__dot" aria-hidden="true" />
          <div>
            <strong>{pc.online ? "Conectado ao PC" : "PC desconectado"}</strong>
            <small>{host}</small>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => {
            haptic.tap();
            onClose();
            onOpenConnection?.();
          }}
        >
          <Wifi size={14} aria-hidden="true" />
          <span>Host / IP</span>
        </button>
      </div>

      {/* 2. Projeção de vídeo (saídas de tela) */}
      <div className="sheet-section">
        <div className="sheet-section__label">Modo de Exibição (Vídeo)</div>
        <div className="inputs-display-grid">
          {DISPLAY_OPTIONS.map(({ id, label, desc, Icon }) => {
            const active = displayMode === id;
            return (
              <button
                key={id}
                type="button"
                className={`inputs-tile${active ? " is-active" : ""}`}
                disabled={!pc.online || switching}
                onClick={() => switchDisplay?.(id)}
              >
                <span className="inputs-tile__icon">
                  <Icon size={18} aria-hidden="true" />
                </span>
                <span className="inputs-tile__text">
                  <strong>{label}</strong>
                  <small>{desc}</small>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. Saída de Áudio */}
      <div className="sheet-section">
        <div className="sheet-section__label">Saída de Áudio</div>
        {devices.length > 0 ? (
          <div className="inputs-audio-list">
            {devices.map((dev) => (
              <button
                key={dev.id}
                type="button"
                className={`inputs-audio-item${dev.isDefault ? " is-active" : ""}`}
                disabled={!pc.online}
                onClick={() => {
                  haptic.tap();
                  audio?.switchDevice?.(dev);
                }}
              >
                <span className="inputs-audio-item__left">
                  <AudioIcon name={dev.name} />
                  <span className="truncate">{dev.name}</span>
                </span>
                {dev.isDefault && <Check size={16} aria-hidden="true" />}
              </button>
            ))}
          </div>
        ) : (
          <p className="muted-hint">
            {pc.online
              ? "Nenhuma saída de áudio detectada no momento."
              : "Conecte ao PC para listar as saídas de áudio."}
          </p>
        )}
      </div>

      {/* 4. Ações Rápidas (Escanear Biblioteca / Atualização APK) */}
      <div className="inputs-footer-actions">
        {onRefreshLibrary && (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!pc.online || refreshing}
            onClick={() => {
              haptic.tap();
              onRefreshLibrary();
              onClose();
            }}
          >
            <RefreshCw size={15} className={refreshing ? "spin" : undefined} aria-hidden="true" />
            <span>Escanear Jogos</span>
          </button>
        )}

        {appUpdate?.hasUpdate && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              haptic.tap();
              onClose();
              appUpdate.openSheet();
            }}
          >
            <ArrowDownToLine size={15} aria-hidden="true" />
            <span>Atualizar v{appUpdate.updateInfo?.latestVersion}</span>
          </button>
        )}
      </div>
    </Sheet>
  );
}
