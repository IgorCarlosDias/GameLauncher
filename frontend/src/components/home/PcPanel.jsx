import { Clock3, Cpu, Keyboard, Loader2, MemoryStick, MonitorSmartphone, Power } from "lucide-react";
import { SERVER_HOST } from "../../api";
import { displayLabel } from "../../hooks/useRemoteInfo";
import { haptic } from "../../lib/haptics";
import QuickBar from "../layout/QuickBar";

function Metric({ icon: Icon, label, value, ratio }) {
  const pct = Math.max(0, Math.min(100, Math.round((ratio ?? 0) * 100)));
  return (
    <div className="pc-metric">
      <span className="pc-metric__label">
        <Icon size={14} aria-hidden="true" />
        {label}
      </span>
      <strong className="pc-metric__value">{value}</strong>
      {ratio !== undefined ? (
        <span className="pc-metric__bar" aria-hidden="true">
          <span style={{ transform: `scaleX(${pct / 100})` }} />
        </span>
      ) : (
        <span className="pc-metric__bar pc-metric__bar--empty" aria-hidden="true" />
      )}
    </div>
  );
}

function formatUptime(hours) {
  const h = Number(hours);
  if (!Number.isFinite(h)) return "—";
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  if (h < 48) return `${h.toFixed(h < 10 ? 1 : 0).replace(".", ",")} h`;
  return `${Math.round(h / 24)} dias`;
}

/**
 * Painel principal do PC na tela Início: identificação e estado da conexão, telemetria
 * (CPU, memória, tempo ligado), volume e as três ações de uso frequente (Energia, Tela e áudio,
 * Teclado). Offline, o painel vira um convite direto para ligar o PC.
 */
export default function PcPanel({
  pc,
  audio,
  remoteInfo,
  hostName,
  onOpenPower,
  onOpenOutputs,
  onOpenKeyboard,
}) {
  const stats = remoteInfo?.stats || null;
  const name = pc.info?.hostname || hostName || stats?.hostname || "Meu PC";
  const address = pc.info?.serverIp || SERVER_HOST || "";
  const online = pc.online;
  const statusText = pc.waking ? "Ligando…" : online ? "Conectado" : pc.checking ? "Procurando o PC…" : "Desligado ou fora da rede";
  const tone = online ? "online" : pc.waking || pc.checking ? "pending" : "offline";

  return (
    <section className={`pc-panel pc-panel--${tone}`} aria-label="Seu PC">
      <header className="pc-panel__head">
        <div className="pc-panel__id">
          <span className="pc-panel__eyebrow">Seu PC</span>
          <h2 className="pc-panel__name">{name}</h2>
          <span className={`status-chip status-chip--${tone}`}>
            <i aria-hidden="true" />
            {statusText}
            {online && address ? <span className="status-chip__meta">{address}</span> : null}
          </span>
        </div>
        <button
          type="button"
          className="station-icon-btn station-icon-btn--outline"
          onClick={() => {
            haptic.select();
            onOpenPower?.();
          }}
          aria-label="Energia do PC"
          title="Energia"
        >
          {pc.waking ? <Loader2 size={19} className="spin" aria-hidden="true" /> : <Power size={19} aria-hidden="true" />}
        </button>
      </header>

      {online ? (
        <>
          <div className="pc-panel__metrics">
            <Metric icon={Cpu} label="Processador" value={stats ? `${stats.cpuPercent}%` : "—"} ratio={stats ? stats.cpuPercent / 100 : undefined} />
            <Metric
              icon={MemoryStick}
              label="Memória"
              value={stats ? `${String(stats.ramUsedGB).replace(".", ",")} GB` : "—"}
              ratio={stats ? stats.ramPercent / 100 : undefined}
            />
            <Metric icon={Clock3} label="Ligado há" value={stats ? formatUptime(stats.uptimeHours) : "—"} />
          </div>

          <div className="pc-panel__volume">
            <QuickBar pc={pc} audio={audio} compact />
          </div>

          <div className="pc-panel__actions">
            <button
              type="button"
              className="action-btn"
              onClick={() => {
                haptic.tap();
                onOpenOutputs?.();
              }}
            >
              <MonitorSmartphone size={18} aria-hidden="true" />
              <span>
                Tela e áudio
                <small>{remoteInfo?.displayMode ? displayLabel(remoteInfo.displayMode) : "Saídas do PC"}</small>
              </span>
            </button>
            <button
              type="button"
              className="action-btn"
              onClick={() => {
                haptic.tap();
                onOpenKeyboard?.();
              }}
            >
              <Keyboard size={18} aria-hidden="true" />
              <span>
                Digitar
                <small>Texto e teclas</small>
              </span>
            </button>
          </div>
        </>
      ) : (
        <div className="pc-panel__offline">
          <p>
            {pc.waking
              ? "Pacote de ligar enviado. O painel atualiza assim que o PC responder."
              : "Ligue o PC pela rede ou confira se ele está na mesma conexão que este celular."}
          </p>
          <button
            type="button"
            className="btn btn-primary"
            disabled={pc.waking}
            onClick={() => {
              haptic.select();
              onOpenPower?.();
            }}
          >
            <Power size={16} aria-hidden="true" />
            <span>{pc.waking ? "Ligando…" : "Ligar o PC"}</span>
          </button>
        </div>
      )}
    </section>
  );
}
