import { memo } from "react";
import { Clock, Gamepad2, Loader2, Play, Star } from "lucide-react";
import PlatformBadge from "../ui/PlatformBadge";
import { getGameGenre, getPlatform } from "../../lib/games";
import { formatPlayTime } from "../../lib/format";
import { useImageCache } from "../../hooks/useImageCache";
import { useLongPress } from "../../hooks/useLongPress";
import { vibrate } from "../../lib/haptics";

/** Variante em lista compacta (mesma interação do card: toque joga, segurar abre ações). */
function GameRow({ game, running, launching, onLaunch, onOpenActions }) {
  // Toque abre os detalhes/ações (evita iniciar um jogo no PC sem querer); jogar é o botão ▶ explícito.
  const { holding, handlers } = useLongPress({
    onPress: () => {
      vibrate(15);
      onOpenActions(game);
    },
    onLongPress: () => onOpenActions(game),
  });
  const { src: cover, onError: handleCoverError } = useImageCache(game.cover);
  const playTime = formatPlayTime(game.playTime);
  const genre = getGameGenre(game);

  return (
    <div className={`game-row${running ? " is-running" : ""}${holding ? " is-holding" : ""}`}>
      <button
        type="button"
        className="game-row__main"
        aria-label={`Detalhes de ${game.name}`}
        {...handlers}
      >
        <span className="game-row__thumb">
          {cover ? (
            <img
              src={cover}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              onError={handleCoverError}
            />
          ) : (
            <Gamepad2 size={20} aria-hidden="true" />
          )}
        </span>

        <span className="game-row__body">
          <strong className="game-row__title">
            {game.favorite && <Star size={12} fill="currentColor" className="game-row__star" aria-label="Favorito" />}
            {game.name}
          </strong>
          <span className="game-row__meta">
            <PlatformBadge platform={getPlatform(game)} compact />
            {genre && <span className="genre-badge is-compact">{genre}</span>}
            <span>
              <Clock size={11} aria-hidden="true" /> {playTime || "Nunca jogado"}
            </span>
            {running && <span className="game-row__live">Em jogo</span>}
          </span>
        </span>
      </button>

      <button
        type="button"
        className="game-row__play"
        disabled={launching}
        onClick={() => {
          vibrate(20);
          onLaunch(game);
        }}
        aria-label={`Jogar ${game.name}`}
      >
        {launching ? <Loader2 size={18} className="spin" /> : <Play size={18} fill="currentColor" />}
      </button>
    </div>
  );
}

export default memo(GameRow);
