import { useEffect, useState } from "react";
import { Clock, Moon, Power, RotateCcw, ShieldX, Timer } from "lucide-react";
import Segmented from "../ui/Segmented";
import Sheet from "../ui/Sheet";
import { formatPowerDurationPt, formatTargetClockTime, formatTimer } from "../../lib/format";
import { haptic } from "../../lib/haptics";

const ACTIONS = {
  sleep: {
    label: "Suspender",
    hint: "Economiza energia e acorda com Wake-on-LAN",
    Icon: Moon,
    tone: "warning",
  },
  sleep_timer: {
    label: "Sleep",
    hint: "Programa um tempo para desligar o PC",
    Icon: Timer,
    tone: "accent",
  },
  restart: {
    label: "Reiniciar",
    hint: "Fecha tudo e reinicia o Windows",
    Icon: RotateCcw,
    tone: "warning",
  },
  shutdown: {
    label: "Desligar",
    hint: "Encerra o Windows por completo",
    Icon: Power,
    tone: "danger",
  },
};

const SLEEP_UNITS = [
  { id: "seconds", label: "Segundos" },
  { id: "minutes", label: "Minutos" },
  { id: "hours", label: "Horas" },
];

const SLEEP_PRESETS = [
  { label: "15 min", amount: "15", unit: "minutes", seconds: 15 * 60 },
  { label: "30 min", amount: "30", unit: "minutes", seconds: 30 * 60 },
  { label: "45 min", amount: "45", unit: "minutes", seconds: 45 * 60 },
  { label: "1 hora", amount: "1", unit: "hours", seconds: 3600 },
  { label: "2 horas", amount: "2", unit: "hours", seconds: 2 * 3600 },
];

const MIN_SLEEP_SEC = 5;
const MAX_SLEEP_SEC = 7 * 24 * 3600;

function parseSleepSeconds(rawAmount, unit) {
  const normalized = String(rawAmount || "").trim().replace(",", ".");
  if (!normalized) return { seconds: 0, error: null };

  const num = Number(normalized);
  if (!Number.isFinite(num) || num <= 0) {
    return { seconds: 0, error: "Informe um tempo maior que zero." };
  }

  const multiplier = unit === "hours" ? 3600 : unit === "minutes" ? 60 : 1;
  const seconds = Math.round(num * multiplier);

  if (seconds < MIN_SLEEP_SEC) {
    return { seconds, error: `O tempo mínimo é de ${MIN_SLEEP_SEC} segundos.` };
  }
  if (seconds > MAX_SLEEP_SEC) {
    return { seconds, error: "O tempo máximo é de 7 dias (168 horas)." };
  }

  return { seconds, error: null };
}

function confirmText(action, timerSec) {
  if (action === "sleep") return "O computador entrará em modo de suspensão agora.";
  const verb = action === "restart" ? "reiniciado" : "desligado";
  return `O computador será ${verb} em ${timerSec} segundos. Você poderá cancelar.`;
}

/** Folha de energia em duas etapas (escolher → configurar/confirmar) para evitar toques acidentais. */
export default function PowerSheet({
  open,
  onClose,
  shutdownScheduled,
  schedule,
  remainingSec = 0,
  timerSec,
  busy,
  onRun,
}) {
  const [pending, setPending] = useState(null);
  const [prevOpen, setPrevOpen] = useState(open);
  const [sleepAmount, setSleepAmount] = useState("");
  const [sleepUnit, setSleepUnit] = useState("minutes");
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [previewNowMs, setPreviewNowMs] = useState(() => Date.now());

  if (prevOpen !== open) {
    setPrevOpen(open);
    if (!open) {
      setPending(null);
      setSleepAmount("");
      setSleepUnit("minutes");
      setSubmitAttempted(false);
    }
  }

  useEffect(() => {
    if (!open || pending !== "sleep_timer") return undefined;
    const id = setInterval(() => {
      setPreviewNowMs(Date.now());
    }, 15_000);
    return () => clearInterval(id);
  }, [open, pending]);

  const run = async (action, payload) => {
    const ok = await onRun(action, payload);
    if (ok) onClose();
  };

  const { seconds: sleepSeconds, error: sleepError } = parseSleepSeconds(sleepAmount, sleepUnit);
  const canConfirmSleep = sleepSeconds >= MIN_SLEEP_SEC && !sleepError;

  const handleConfirmSleep = (e) => {
    e.preventDefault();
    if (!canConfirmSleep) {
      setSubmitAttempted(true);
      haptic.warn();
      return;
    }
    run("sleep_timer", { delaySeconds: sleepSeconds });
  };

  const isSleepActive = schedule?.action === "sleep_timer";

  return (
    <Sheet open={open} onClose={onClose} title="Energia do PC">
      {shutdownScheduled && (
        <button type="button" className="power-cancel" onClick={() => run("cancel")} disabled={busy}>
          <ShieldX size={20} />
          <span>
            <strong>{isSleepActive ? "Cancelar Sleep programado" : "Cancelar desligamento"}</strong>
            <small>
              {isSleepActive
                ? `Desligamento em ${formatTimer(remainingSec)} (às ${formatTargetClockTime(
                    schedule.localTargetAt,
                    previewNowMs
                  )})`
                : remainingSec > 0
                ? `Restam ${remainingSec}s para a ação programada`
                : "Há uma ação de energia programada"}
            </small>
          </span>
        </button>
      )}

      {!pending ? (
        <div className="power-list">
          {Object.entries(ACTIONS).map(([id, { label, hint, Icon, tone }]) => (
            <button
              key={id}
              type="button"
              className={`power-item power-item--${tone}`}
              onClick={() => {
                haptic.select();
                setPreviewNowMs(Date.now());
                if (id === "sleep_timer") {
                  setSleepAmount("");
                  setSleepUnit("minutes");
                  setSubmitAttempted(false);
                }
                setPending(id);
              }}
            >
              <span className="power-item__icon">
                <Icon size={22} />
              </span>
              <span className="power-item__text">
                <strong>{label}</strong>
                <small>{hint}</small>
              </span>
            </button>
          ))}
        </div>
      ) : pending === "sleep_timer" ? (
        <form className="power-sleep" onSubmit={handleConfirmSleep}>
          <div className="power-sleep__header">
            <h3>Sleep — Desligamento programado</h3>
            <p>Informe o tempo desejado para desligar o computador:</p>
          </div>

          <div className="field">
            <label className="field__label" htmlFor="sleep-timer-amount">
              Tempo para desligar
            </label>
            <input
              id="sleep-timer-amount"
              type="number"
              inputMode="decimal"
              min={sleepUnit === "seconds" ? MIN_SLEEP_SEC : 1}
              step="any"
              className="field__input power-sleep__input"
              placeholder={
                sleepUnit === "hours" ? "Ex: 1.5" : sleepUnit === "seconds" ? "Ex: 60" : "Ex: 30"
              }
              value={sleepAmount}
              onChange={(e) => {
                setSleepAmount(e.target.value);
                setSubmitAttempted(false);
                setPreviewNowMs(Date.now());
              }}
              autoFocus
            />
          </div>

          <Segmented
            options={SLEEP_UNITS}
            value={sleepUnit}
            onChange={(nextUnit) => {
              setSleepUnit(nextUnit);
              setSubmitAttempted(false);
              setPreviewNowMs(Date.now());
            }}
            label="Unidade de tempo do Sleep"
            className="segmented--wide"
          />

          <div className="power-sleep__presets" role="group" aria-label="Atalhos de tempo">
            {SLEEP_PRESETS.map((preset) => {
              const active = canConfirmSleep && sleepSeconds === preset.seconds;
              return (
                <button
                  key={preset.label}
                  type="button"
                  className={`chip power-sleep__chip${active ? " is-active" : ""}`}
                  onClick={() => {
                    haptic.tap();
                    setSleepAmount(preset.amount);
                    setSleepUnit(preset.unit);
                    setSubmitAttempted(false);
                    setPreviewNowMs(Date.now());
                  }}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          {canConfirmSleep ? (
            <div className="power-sleep__preview">
              <Clock size={16} aria-hidden="true" />
              <span>
                O PC será desligado em <strong>{formatPowerDurationPt(sleepSeconds)}</strong> (às{" "}
                <strong>{formatTargetClockTime(previewNowMs + sleepSeconds * 1000, previewNowMs)}</strong>).
                {shutdownScheduled && " A programação atual será substituída."}
              </span>
            </div>
          ) : (sleepError || submitAttempted) ? (
            <p className="power-sleep__error" role="alert">
              {sleepError || "Digite ou selecione um tempo para programar o Sleep."}
            </p>
          ) : null}

          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                haptic.tap();
                setPending(null);
              }}
            >
              Voltar
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!canConfirmSleep || busy}
            >
              Programar Sleep
            </button>
          </div>
        </form>
      ) : (
        <div className="power-confirm">
          <h3>{ACTIONS[pending].label} o PC?</h3>
          <p>{confirmText(pending, timerSec)}</p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                haptic.tap();
                setPending(null);
              }}
            >
              Voltar
            </button>
            <button
              type="button"
              className={`btn ${ACTIONS[pending].tone === "danger" ? "btn-danger" : "btn-primary"}`}
              onClick={() => run(pending)}
              disabled={busy}
            >
              Confirmar
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
