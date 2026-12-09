import React from "react";
import { CheckCircle2, Globe, Loader2, Trash2 } from "lucide-react";
import { isCloudAuthConfigured } from "../../lib/supabaseCloud";

/** Seção de Configurações: account (extraída de SettingsPage). */
export default function AccountSection({
  activeDisplayName,
  cloudSession,
  googleFeedback,
  googleIdentity,
  handleDeleteAccount,
  handleLinkGoogle,
  handleRefreshAccountStatus,
  linkedSteamId,
  linkingGoogle,
}) {
  return (
    <>
      <div className="settings-group">
        <span className="settings-group__label">Perfil na Cloud</span>
        <div className="settings-list">
          <div className="settings-row">
            <div className="settings-row__info">
              <div className="settings-row__title-line">
                <span className="settings-row__title">{activeDisplayName}</span>
                <span
                  className={`settings-badge ${
                    cloudSession ? "settings-badge--ok" : "settings-badge--neutral"
                  }`}
                >
                  <span className="settings-badge__dot" />
                  {cloudSession ? "Conectado" : "Modo Local"}
                </span>
              </div>
              <p className="settings-row__desc">
                {linkedSteamId ? (
                  <>
                    Steam vinculada: <code>{linkedSteamId}</code>
                    {googleIdentity?.email ? ` • Google: ${googleIdentity.email}` : ""}
                  </>
                ) : googleIdentity?.email ? (
                  <>Conta vinculada ao e-mail {googleIdentity.email}.</>
                ) : (
                  "Seus PCs, jogos e saves ficam vinculados exclusivamente à sua conta."
                )}
              </p>
            </div>
          </div>

          {isCloudAuthConfigured && (
            <div className="settings-row settings-row--stack-mobile">
              <div className="settings-row__info">
                <div className="settings-row__title-line">
                  <span className="settings-row__title">Conta Google</span>
                  <span
                    className={`settings-badge ${
                      googleIdentity
                        ? "settings-badge--ok"
                        : cloudSession
                          ? "settings-badge--warn"
                          : "settings-badge--neutral"
                    }`}
                  >
                    <span className="settings-badge__dot" />
                    {googleIdentity
                      ? "Vinculada"
                      : cloudSession
                        ? "Não vinculada"
                        : "Desconectada"}
                  </span>
                </div>
                <p className="settings-row__desc">
                  {googleIdentity
                    ? `Conectada como ${googleIdentity.email || "Conta Google"}. Você pode entrar com Google ou Steam no mesmo perfil.`
                    : cloudSession
                      ? "Vincule o login com Google para acessar este mesmo perfil em qualquer dispositivo."
                      : "Entre com sua conta Google para sincronizar PCs, jogos e saves na Cloud."}
                </p>
                {googleFeedback && (
                  <p
                    className={`settings-row__feedback settings-row__feedback--${googleFeedback.type}`}
                    role="status"
                  >
                    {googleFeedback.message}
                  </p>
                )}
              </div>
              <div className="settings-row__control">
                {googleIdentity ? (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={linkingGoogle}
                    onClick={handleRefreshAccountStatus}
                  >
                    {linkingGoogle ? (
                      <Loader2 size={15} className="spin" />
                    ) : (
                      <CheckCircle2 size={15} />
                    )}
                    <span>{linkingGoogle ? "Atualizando..." : "Google Conectado"}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={linkingGoogle}
                    onClick={handleLinkGoogle}
                  >
                    {linkingGoogle ? (
                      <Loader2 size={15} className="spin" />
                    ) : (
                      <Globe size={15} />
                    )}
                    <span>
                      {linkingGoogle
                        ? "Conectando..."
                        : cloudSession
                          ? "Vincular Conta Google"
                          : "Entrar com Google"}
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {isCloudAuthConfigured && cloudSession && (
        <div className="settings-group">
          <span className="settings-group__label">Privacidade & Dados</span>
          <div className="settings-list">
            <div className="settings-row settings-row--danger settings-row--stack-mobile">
              <div className="settings-row__info">
                <span className="settings-row__title">Excluir conta e dados</span>
                <p className="settings-row__desc">
                  Remove permanentemente sua conta e todos os PCs, jogos e saves associados na Cloud.
                </p>
              </div>
              <div className="settings-row__control">
                <button
                  type="button"
                  className="btn btn-danger-soft"
                  onClick={handleDeleteAccount}
                >
                  <Trash2 size={15} />
                  <span>Excluir minha conta</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  
  );
}
