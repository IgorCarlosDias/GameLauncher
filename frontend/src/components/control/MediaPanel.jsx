import { ChevronsDown, ChevronsUp, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { usePersistentHold } from "../../hooks/useLongPress";
import { displayLabel } from "../../hooks/useRemoteInfo";
import { haptic } from "../../lib/haptics";
import QuickBar from "../layout/QuickBar";

const PAGE_STEP = 98;
const DISPLAY_MODES = ["internal", "external", "extend", "clone"];

function useRepeat(enabled, run) {
  return usePersistentHold({
    enabled,
    keepAliveMs: 110,
    onDown: () => {
      haptic.tap();
      run();
    },
    onKeepAlive: run,
    onUp: () => {},
    onFallbackClick: () => {
      haptic.tap();
      run();
    },
  });
}

/**
 * Mídia, volume, rolagem de página e saída de vídeo, organizados em blocos empilhados
 * (sem colunas de "VOL" e "PG" laterais).
 */
export default function MediaPanel({ pcOnline, audio, remoteInfo, onSendMedia, onScrollStep }) {
  const pageUp = useRepeat(Boolean(pcOnline), () => onScrollStep?.(PAGE_STEP));
  const pageDown = useRepeat(Boolean(pcOnline), () => onScrollStep?.(-PAGE_STEP));

  return (
    <div className="control-stack">
      <section className="control-block" aria-labelledby="media-title">
        <h3 id="media-title" className="control-block__title">
          Reprodução
        </h3>
        <div className="transport">
          <button type="button" className="transport__btn" disabled={!pcOnline} onClick={() => onSendMedia?.("prev")} aria-label="Faixa anterior">
            <SkipBack size={20} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="transport__btn transport__btn--main"
            disabled={!pcOnline}
            onClick={() => onSendMedia?.("play_pause")}
            aria-label="Reproduzir ou pausar"
          >
            <Play size={20} aria-hidden="true" />
            <Pause size={20} aria-hidden="true" />
          </button>
          <button type="button" className="transport__btn" disabled={!pcOnline} onClick={() => onSendMedia?.("next")} aria-label="Próxima faixa">
            <SkipForward size={20} aria-hidden="true" />
          </button>
        </div>
        {audio && <QuickBar pc={{ online: pcOnline }} audio={audio} compact />}
      </section>

      <section className="control-block" aria-labelledby="page-title">
        <h3 id="page-title" className="control-block__title">
          Rolagem de página
        </h3>
        <div className="split-buttons">
          <button type="button" className={`split-buttons__btn${pageUp.holding ? " is-holding" : ""}`} disabled={!pcOnline} {...pageUp.handlers}>
            <ChevronsUp size={18} aria-hidden="true" />
            <span>Subir</span>
          </button>
          <button type="button" className={`split-buttons__btn${pageDown.holding ? " is-holding" : ""}`} disabled={!pcOnline} {...pageDown.handlers}>
            <ChevronsDown size={18} aria-hidden="true" />
            <span>Descer</span>
          </button>
        </div>
      </section>

      {remoteInfo && (
        <section className="control-block" aria-labelledby="display-title">
          <h3 id="display-title" className="control-block__title">
            Saída de vídeo
          </h3>
          <div className="segmented-grid" role="radiogroup" aria-label="Saída de vídeo do PC">
            {DISPLAY_MODES.map((mode) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={remoteInfo.displayMode === mode}
                className={`segmented-grid__item${remoteInfo.displayMode === mode ? " is-active" : ""}`}
                disabled={!pcOnline || remoteInfo.switching}
                onClick={() => {
                  haptic.select();
                  remoteInfo.switchDisplay?.(mode);
                }}
              >
                {displayLabel(mode)}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
