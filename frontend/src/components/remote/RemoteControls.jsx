import React from "react";
import {
  Monitor,
  Tv,
  Speaker,
  Headphones,
  SkipBack,
  Play,
  SkipForward,
  XSquare,
  ChevronDown,
  Cpu,
  HardDrive,
  Clock,
  Keyboard,
  Upload,
  Volume2,
} from "lucide-react";
import { systemApi } from "../../api";
import { haptic } from "../../lib/haptics";
import { useToast } from "../../hooks/useToast";

function AudioDeviceIcon({ name = "" }) {
  const lower = name.toLowerCase();
  if (lower.includes("tv") || lower.includes("hdmi") || lower.includes("lg") || lower.includes("samsung")) {
    return <Tv size={17} aria-hidden="true" />;
  }
  if (lower.includes("headset") || lower.includes("fone") || lower.includes("headphone")) {
    return <Headphones size={17} aria-hidden="true" />;
  }
  return <Speaker size={17} aria-hidden="true" />;
}

export default function RemoteControls({
  audio,
  remoteInfo,
  onCloseGameSoft,
  onOpenFiles,
  pcOnline,
}) {
  const toast = useToast();

  const { stats, displayMode, switching, switchDisplay } = remoteInfo;

  const devices = audio.devices || [];
  const activeAudioDevice = devices.find((d) => d.isDefault) || devices[0] || null;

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

  async function handleMedia(action, label) {
    haptic.tap();
    try {
      await systemApi.media(action);
      if (label) toast.show(label, "info");
    } catch {
      toast.show("Falha ao controlar mídia", "error");
    }
  }

  function handleAudioDeviceChange(e) {
    const selectedId = e.target.value;
    const dev = devices.find((d) => String(d.id) === String(selectedId));
    if (dev) {
      audio.switchDevice(dev);
    }
  }

  return (
    <div className="remote-bento-grid">
      {/* 1. Telemetria do PC (largura total no topo) */}
      {stats && (
        <section className="remote-card pc-telemetry-strip remote-bento-full" aria-label="Status do Computador">
          <div className="telemetry-bar-item telemetry-bar-item--cpu">
            <div className="telemetry-bar-label">
              <span className="telemetry-bar-title">
                <Cpu size={13} aria-hidden="true" /> CPU
              </span>
              <strong>{stats.cpuPercent}%</strong>
            </div>
            <div className="meter-track">
              <div
                className="meter-fill meter-fill--cpu"
                style={{ width: `${Math.min(100, stats.cpuPercent)}%` }}
              />
            </div>
          </div>

          <div className="telemetry-bar-item telemetry-bar-item--ram">
            <div className="telemetry-bar-label">
              <span className="telemetry-bar-title">
                <HardDrive size={13} aria-hidden="true" /> RAM
              </span>
              <strong className="telemetry-bar-value--nowrap">
                {stats.ramUsedGB}/{stats.ramTotalGB} GB
              </strong>
            </div>
            <div className="meter-track">
              <div
                className="meter-fill meter-fill--ram"
                style={{ width: `${Math.min(100, stats.ramPercent)}%` }}
              />
            </div>
          </div>

          <div className="telemetry-uptime-pill">
            <span className="telemetry-bar-title">
              <Clock size={12} aria-hidden="true" /> Ativo
            </span>
            <strong>{stats.uptimeHours}h</strong>
          </div>
        </section>
      )}

      {/* 2. Projeção de Tela (Azul Real — apenas Tela do PC e TV da Sala) */}
      <section className="remote-card">
        <div className="remote-card-header">
          <div className="remote-card-title-group">
            <Monitor size={16} className="remote-card-icon remote-card-icon--nav" aria-hidden="true" />
            <h3>Projeção de Tela</h3>
          </div>
          <span className="remote-badge-status remote-badge-status--nav">
            {displayMode === "external"
              ? "TV da Sala"
              : displayMode === "internal"
              ? "Tela do PC"
              : displayMode === "extend"
              ? "Estendida"
              : displayMode === "clone"
              ? "Duplicada"
              : "Automático"}
          </span>
        </div>

        <div className="remote-grid-2">
          <button
            type="button"
            className={`btn-selector ${displayMode === "internal" ? "is-active" : ""}`}
            onClick={() => switchDisplay("internal")}
            disabled={switching || !pcOnline}
          >
            <Monitor size={19} aria-hidden="true" />
            <div className="btn-selector-text">
              <strong>Tela do PC</strong>
              <small>Somente PC</small>
            </div>
          </button>

          <button
            type="button"
            className={`btn-selector ${displayMode === "external" ? "is-active" : ""}`}
            onClick={() => switchDisplay("external")}
            disabled={switching || !pcOnline}
          >
            <Tv size={19} aria-hidden="true" />
            <div className="btn-selector-text">
              <strong>TV da Sala</strong>
              <small>Segunda tela</small>
            </div>
          </button>
        </div>
      </section>

      {/* 3. Dispositivo de Áudio (Select/Dropdown compacto — Âmbar) */}
      <section className="remote-card">
        <div className="remote-card-header">
          <div className="remote-card-title-group">
            <Volume2 size={16} className="remote-card-icon remote-card-icon--audio" aria-hidden="true" />
            <h3>Dispositivo de Áudio</h3>
          </div>
          {devices.length > 0 && (
            <span className="remote-badge-status remote-badge-status--audio">
              {devices.length} {devices.length === 1 ? "saída" : "saídas"}
            </span>
          )}
        </div>

        {devices.length > 0 ? (
          <div className={`audio-select-wrap${!pcOnline ? " is-disabled" : ""}`}>
            <span className="audio-select-icon">
              <AudioDeviceIcon name={activeAudioDevice?.name} />
            </span>
            <span className="audio-select-display">
              {activeAudioDevice?.name || "Selecionar saída"}
            </span>
            <ChevronDown size={16} className="audio-select-chevron" aria-hidden="true" />
            <select
              className="audio-select-native"
              value={activeAudioDevice?.id ?? ""}
              onChange={handleAudioDeviceChange}
              disabled={!pcOnline}
              aria-label="Selecionar dispositivo de saída de áudio"
            >
              {devices.map((dev) => (
                <option key={dev.id} value={dev.id}>
                  {dev.name}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <p className="muted-hint">Nenhuma saída de áudio detectada no momento.</p>
        )}
      </section>

      {/* 4. Reprodução de Mídia (Âmbar) */}
      <section className="remote-card">
        <div className="remote-card-header">
          <div className="remote-card-title-group">
            <Play size={16} className="remote-card-icon remote-card-icon--audio" aria-hidden="true" />
            <h3>Reprodução de Mídia</h3>
          </div>
        </div>
        <div className="remote-actions-row">
          <button
            type="button"
            className="btn btn-audio-soft media-ctrl-btn"
            onClick={() => handleMedia("prev", "Faixa anterior")}
            disabled={!pcOnline}
            aria-label="Faixa anterior"
          >
            <SkipBack size={20} />
          </button>
          <button
            type="button"
            className="btn btn-audio media-ctrl-btn media-ctrl-btn--play"
            onClick={() => handleMedia("play_pause", "Play / Pause")}
            disabled={!pcOnline}
            aria-label="Play / Pause"
          >
            <Play size={22} fill="currentColor" />
          </button>
          <button
            type="button"
            className="btn btn-audio-soft media-ctrl-btn"
            onClick={() => handleMedia("next", "Próxima faixa")}
            disabled={!pcOnline}
            aria-label="Próxima faixa"
          >
            <SkipForward size={20} />
          </button>
        </div>
      </section>

      {/* 5. Atalhos do Windows (Ardósia/Índigo) + Fechar Janela Alt+F4 (Carmesim Destrutivo) */}
      <section className="remote-card">
        <div className="remote-card-header">
          <div className="remote-card-title-group">
            <Keyboard size={16} className="remote-card-icon remote-card-icon--input" aria-hidden="true" />
            <h3>Atalhos do Windows</h3>
          </div>
        </div>
        <div className="shortcut-buttons-grid">
          <button
            type="button"
            className="btn btn-input-soft"
            onClick={() => handleKey("alttab", "Alt + Tab")}
            disabled={!pcOnline}
          >
            Alt + Tab
          </button>
          <button
            type="button"
            className="btn btn-input-soft"
            onClick={() => handleKey("wind", "Área de Trabalho")}
            disabled={!pcOnline}
            title="Área de Trabalho (Win + D)"
          >
            Desktop
          </button>
          <button
            type="button"
            className="btn btn-input-soft"
            onClick={() => handleKey("win", "Menu Iniciar")}
            disabled={!pcOnline}
          >
            Win
          </button>
          <button
            type="button"
            className="btn btn-input-soft"
            onClick={() => handleKey("escape", "Esc")}
            disabled={!pcOnline}
          >
            Esc
          </button>
        </div>

        <button
          type="button"
          className="btn btn-danger-soft btn-block"
          onClick={() => {
            haptic.heavy();
            onCloseGameSoft?.();
          }}
          disabled={!pcOnline}
        >
          <XSquare size={17} />
          <span>Fechar Janela (Alt + F4)</span>
        </button>

        {onOpenFiles && (
          <button
            type="button"
            className="btn btn-primary btn-block"
            style={{ marginTop: "0.55rem" }}
            onClick={() => {
              haptic.select();
              onOpenFiles();
            }}
            disabled={!pcOnline}
          >
            <Upload size={17} />
            <span>Enviar Arquivos para o PC</span>
          </button>
        )}
      </section>
    </div>
  );
}
