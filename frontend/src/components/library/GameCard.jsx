import { memo, useState } from "react";
import { Clock, Gamepad2, Loader2, Play, Star } from "lucide-react";
import PlatformBadge from "../ui/PlatformBadge";
import { getPlatform } from "../../lib/games";
import { formatPlayTime } from "../../lib/format";
import { useImageCache } from "../../hooks/useImageCache";
import { useLongPress } from "../../hooks/useLongPress";
import { vibrate } from "../../lib/haptics";

// Capas da Steam são retrato (600x900). Imagens quase quadradas ou em paisagem
// (ícones extraídos do .exe/.ico) são tratadas como ícone para não serem cortadas.
const isIconShaped = (img) =>
  img.naturalWidth > 0 && img.naturalHeight > 0 && img.naturalWidth / img.naturalHeight > 0.85;

/**
 * Card de capa limpo (grade / carrossel Continuar Jogando):
 * - Sem tags de gênero sobre a arte
 * - Ícone minimalista da plataforma em bg-black/70 no canto superior
 * - Gradiente escuro na base com título (line-clamp-2) + botão ▶ Jogar alinhados sem colisão
 * - Toque/segurar abre as ações; só o botão ▶ inicia o jogo
 */
function GameCard({ game, running, launching, variant = "grid", onLaunch, onOpenActions }) {
  // Toque abre os detalhes/ações (evita iniciar um jogo no PC sem querer ao rolar a grade);
  // jogar fica no botão ▶ explícito.
  const { holding, handlers } = useLongPress({
    onPress: () => {
      vibrate(15);
      onOpenActions(game);
    },
    onLongPress: () => onOpenActions(game),
  });

  const platform = getPlatform(game);
  const playTime = formatPlayTime(game.playTime);
  const { src: cover, isCachedBlob, onError: handleCoverError } = useImageCache(game.cover, [
    game.steamCdnCover,
    game.localCover,
  ]);

  const [iconShaped, setIconShaped] = useState(false);
  const handleLoaded = (img) => {
    if (!img || !img.complete || img.naturalWidth === 0) return;
    img.classList.add("is-loaded");
    setIconShaped(isIconShaped(img));
  };

  const classes = [
    "game-card",
    `game-card--${variant}`,
    running && "is-running",
    launching && "is-launching",
    holding && "is-holding",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={classes}>
      <button
        type="button"
        className="game-card__main"
        aria-label={`Detalhes de ${game.name}`}
        {...handlers}
      >
        <span
          className={`game-card__art${cover && iconShaped ? " game-card__art--icon" : ""}`}
          style={cover && iconShaped ? { "--art-bg": `url("${cover}")` } : undefined}
        >
          {cover ? (
            <img
              ref={handleLoaded}
              className={`game-card__img${isCachedBlob ? " is-loaded" : ""}`}
              src={cover}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              onLoad={(e) => handleLoaded(e.currentTarget)}
              onError={handleCoverError}
            />
          ) : (
            <span className="game-card__placeholder" aria-hidden="true">
              <Gamepad2 size={32} />
              <span className="game-card__placeholder-initials">
                {(game.name || "GL").slice(0, 2).toUpperCase()}
              </span>
            </span>
          )}
        </span>

        <span className="game-card__shade" aria-hidden="true" />

        <span className="game-card__top-row">
          <span className="game-card__top-left">
            <PlatformBadge platform={platform} iconOnly />
            {running && (
              <span className="game-card__live">
                <i aria-hidden="true" /> Em jogo
              </span>
            )}
          </span>

          {game.favorite && (
            <span className="game-card__fav" aria-label="Favorito">
              <Star size={12} fill="currentColor" />
            </span>
          )}
        </span>

        <span className="game-card__info">
          <strong className="game-card__title">{game.name}</strong>
          <span className="game-card__meta">
            <span className="game-card__meta-time">
              <Clock size={11} aria-hidden="true" />
              <span>{playTime || "Nunca jogado"}</span>
            </span>
            {game.cloudOnly && (
              <span className="game-card__meta-time game-card__meta-time--muted">
                Na conta Steam
              </span>
            )}
          </span>
        </span>

        {launching && (
          <span className="game-card__launching" role="status">
            <Loader2 size={24} className="spin" aria-hidden="true" />
            <span>Iniciando…</span>
          </span>
        )}
      </button>

      <button
        type="button"
        className="game-card__play"
        disabled={launching}
        onClick={() => {
          vibrate(20);
          onLaunch(game);
        }}
        aria-label={`Jogar ${game.name}`}
      >
        <Play size={15} fill="currentColor" />
      </button>
    </div>
  );
}

export default memo(GameCard);
