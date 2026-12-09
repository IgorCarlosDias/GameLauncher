import React from "react";
import { X, Rocket, CheckCircle2, Gamepad2 } from "lucide-react";
import { useImageCache } from "../../hooks/useImageCache";

export default function SphericalNotification({ notification, isLeaving, onDismiss }) {
  const { src: coverSrc, onError: handleCoverError } = useImageCache(notification?.cover);

  if (!notification) return null;

  const isEnded = notification.kind === "ended";

  return (
    <div
      key={notification.key}
      className={`launch-notification-toast ${isEnded ? "is-ended" : "is-started"}${
        isLeaving ? " is-leaving" : ""
      }`}
      onClick={onDismiss}
      role="status"
      aria-live="polite"
    >
      <div className="launch-toast-card">
        <div className="launch-toast-body">
          {coverSrc ? (
            <img
              src={coverSrc}
              alt={notification.name}
              className="launch-toast-thumb"
              loading="eager"
              onError={handleCoverError}
            />
          ) : (
            <div className="launch-toast-thumb placeholder">
              <Gamepad2 size={14} aria-hidden="true" />
            </div>
          )}

          <div className="launch-toast-info">
            <div className="launch-toast-badge-row">
              <span className="launch-toast-badge">
                {isEnded ? (
                  <>
                    <CheckCircle2 size={11} className="launch-badge-icon" aria-hidden="true" />
                    <span>Encerrado</span>
                  </>
                ) : (
                  <>
                    <Rocket size={11} className="launch-badge-icon" aria-hidden="true" />
                    <span>Iniciado</span>
                  </>
                )}
              </span>
              <strong className="launch-toast-title">{notification.name}</strong>
            </div>
            <span className="launch-toast-playtime">
              {isEnded ? "Sessão: " : "Tempo jogado: "}
              <strong>{notification.detail}</strong>
            </span>
          </div>

          <button
            type="button"
            className="launch-toast-close"
            onClick={(e) => {
              e.stopPropagation();
              onDismiss();
            }}
            title="Fechar notificação"
            aria-label="Fechar notificação"
          >
            <X size={14} />
          </button>
        </div>
        <div className="launch-toast-timer-bar" />
      </div>
    </div>
  );
}
