import { ChevronDown, Clock3, Cpu, FolderUp, Headphones, MemoryStick, Speaker, Tv, XSquare } from "lucide-react";
import { haptic } from "../../lib/haptics";

function OutputIcon({ name = "" }) {
  const lower = name.toLowerCase();
  if (lower.includes("tv") || lower.includes("hdmi")) return <Tv size={17} aria-hidden="true" />;
  if (lower.includes("headset") || lower.includes("fone") || lower.includes("headphone")) {
    return <Headphones size={17} aria-hidden="true" />;
  }
  return <Speaker size={17} aria-hidden="true" />;
}

function Stat({ icon: Icon, label, value }) {
  return (
    <div className="sys-stat">
      <Icon size={15} aria-hidden="true" />
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

/** Aba Sistema: leitura do PC, saída de áudio, envio de arquivos e fechamento da janela em foco. */
export default function SystemPanel({ pcOnline, audio, remoteInfo, onOpenFiles, onCloseWindow }) {
  const stats = remoteInfo?.stats || null;
  const devices = audio?.devices || [];
  const current = devices.find((d) => d.isDefault) || devices[0] || null;

  return (
    <div className="control-stack">
      <section className="control-block" aria-labelledby="sys-status-title">
        <h3 id="sys-status-title" className="control-block__title">
          Estado do PC
        </h3>
        <div className="sys-stats">
          <Stat icon={Cpu} label="Processador" value={stats ? `${stats.cpuPercent}%` : "—"} />
          <Stat icon={MemoryStick} label="Memória" value={stats ? `${String(stats.ramUsedGB).replace(".", ",")} de ${String(stats.ramTotalGB).replace(".", ",")} GB` : "—"} />
          <Stat icon={Clock3} label="Ligado há" value={stats?.uptimeHours ? `${String(stats.uptimeHours).replace(".", ",")} h` : "—"} />
        </div>
      </section>

      <section className="control-block" aria-labelledby="sys-audio-title">
        <h3 id="sys-audio-title" className="control-block__title">
          Saída de áudio
        </h3>
        {devices.length > 0 ? (
          <label className={`select-field${!pcOnline ? " is-disabled" : ""}`}>
            <OutputIcon name={current?.name} />
            <span className="select-field__value">{current?.name || "Selecionar saída"}</span>
            <ChevronDown size={16} aria-hidden="true" />
            <select
              value={current?.id ?? ""}
              disabled={!pcOnline}
              aria-label="Saída de áudio do PC"
              onChange={(e) => {
                const dev = devices.find((d) => String(d.id) === String(e.target.value));
                if (dev) audio.switchDevice(dev);
              }}
            >
              {devices.map((dev) => (
                <option key={dev.id} value={dev.id}>
                  {dev.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="muted-hint">Nenhuma saída de áudio detectada.</p>
        )}
      </section>

      <section className="control-block" aria-labelledby="sys-actions-title">
        <h3 id="sys-actions-title" className="control-block__title">
          Ações
        </h3>
        <div className="control-actions">
          <button
            type="button"
            className="btn btn-secondary btn-block"
            disabled={!pcOnline}
            onClick={() => {
              haptic.select();
              onOpenFiles?.();
            }}
          >
            <FolderUp size={17} aria-hidden="true" />
            <span>Enviar arquivos para o PC</span>
          </button>
          <button
            type="button"
            className="btn btn-danger-soft btn-block"
            disabled={!pcOnline}
            onClick={() => {
              haptic.heavy();
              onCloseWindow?.();
            }}
          >
            <XSquare size={17} aria-hidden="true" />
            <span>Fechar janela em foco (Alt + F4)</span>
          </button>
        </div>
      </section>
    </div>
  );
}
