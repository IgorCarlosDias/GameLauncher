import React from "react";
import { Loader2, RefreshCw } from "lucide-react";
import ProviderIcon from "../../components/auth/ProviderIcon";

/** Seção de Configurações: steam (extraída de SettingsPage). */
export default function SteamSection({
  activeDisplayName,
  handleLinkSteam,
  handleSyncSteamProfile,
  linkedSteamId,
  linkingSteam,
  steamSyncNotice,
  syncingSteamProfile,
}) {
  return (
    <>
      <div className="settings-group">
        <span className="settings-group__label">Conta Vinculada</span>
        <div className="settings-list">
          <div className="settings-row settings-row--stack-mobile">
            <div className="settings-row__info">
              <div className="settings-row__title-line">
                <span className="settings-row__title">Conta Steam</span>
                <span
                  className={`settings-badge ${
                    linkedSteamId
                      ? "settings-badge--ok"
                      : "settings-badge--warn"
                  }`}
                >
                  <span className="settings-badge__dot" />
                  {linkedSteamId ? "Vinculada" : "Não vinculada"}
                </span>
              </div>
              <p className="settings-row__desc">
                {linkedSteamId ? (
                  <>
                    {activeDisplayName} • SteamID64:{" "}
                    <code>{linkedSteamId}</code>
                  </>
                ) : (
                  "Vincule sua conta Steam para sincronizar conquistas e tempo de jogo automaticamente sem precisar de API Key."
                )}
              </p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                className="btn btn-primary"
                disabled={linkingSteam}
                onClick={handleLinkSteam}
              >
                {linkingSteam ? (
                  <Loader2 size={15} className="spin" />
                ) : (
                  <ProviderIcon provider="steam" size={15} />
                )}
                <span>
                  {linkingSteam
                    ? "Conectando..."
                    : linkedSteamId
                      ? "Trocar Conta Steam"
                      : "Vincular Conta Steam"}
                </span>
              </button>
            </div>
          </div>

          {linkedSteamId && (
            <div className="settings-row settings-row--stack-mobile">
              <div className="settings-row__info">
                <span className="settings-row__title">Atualizar perfil Steam</span>
                <p className="settings-row__desc">
                  Busca novamente seu nome de exibição e avatar público diretamente da Steam.
                </p>
              </div>
              <div className="settings-row__control">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={syncingSteamProfile}
                  onClick={handleSyncSteamProfile}
                >
                  <RefreshCw
                    size={15}
                    className={syncingSteamProfile ? "spin" : ""}
                  />
                  <span>
                    {syncingSteamProfile ? "Sincronizando..." : "Sincronizar Biblioteca"}
                  </span>
                </button>
              </div>
              {steamSyncNotice && (
                <p
                  className={`settings-sync-notice settings-sync-notice--${steamSyncNotice.type}`}
                  style={{ marginTop: "0.65rem", fontSize: "0.82rem", lineHeight: 1.45 }}
                >
                  {steamSyncNotice.message}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  
  );
}
