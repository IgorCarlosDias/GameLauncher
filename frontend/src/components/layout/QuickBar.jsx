import { Volume1, Volume2, VolumeX } from "lucide-react";
import Slider from "../ui/Slider";
import { vibrate } from "../../lib/haptics";

function VolumeIcon({ muted, volume }) {
  if (muted || volume === 0) return <VolumeX size={19} />;
  return volume < 50 ? <Volume1 size={19} /> : <Volume2 size={19} />;
}

/**
 * Controle de volume mestre (Mudo + Slider + Porcentagem).
 * Botão de energia foi movido para o badge de status no topo por segurança.
 */
export default function QuickBar({ pc, audio, compact = false }) {
  const disabled = !pc.online;

  const handleMute = () => {
    vibrate(15);
    audio.toggleMute();
  };

  return (
    <div className={`quickbar${disabled ? " is-disabled" : ""}${compact ? " quickbar--sidebar" : ""}`}>
      <button
        type="button"
        className={`icon-btn quickbar__mute${audio.muted ? " is-muted" : ""}`}
        onClick={handleMute}
        disabled={disabled}
        aria-label={audio.muted ? "Ativar som" : "Silenciar"}
        aria-pressed={audio.muted}
      >
        <VolumeIcon muted={audio.muted} volume={audio.volume} />
      </button>

      <Slider
        label="Volume do PC"
        value={audio.muted ? 0 : audio.volume}
        onDragStart={audio.startDrag}
        onChange={audio.setLevel}
        onCommit={audio.commitLevel}
        disabled={disabled}
        className={audio.muted ? "is-muted" : ""}
      />

      <output className="quickbar__value" aria-live="off">
        {audio.muted ? "Mudo" : `${audio.volume}%`}
      </output>
    </div>
  );
}
