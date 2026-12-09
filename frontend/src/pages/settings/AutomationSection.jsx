import React from "react";
import { Download, Loader2, RefreshCw, Save } from "lucide-react";

/** Seção de Configurações: automation (extraída de SettingsPage). */
export default function AutomationSection({
  appUpdate,
  fireHaptic,
  form,
  handleSave,
  handleSaveUploadFolder,
  onBack,
  saving,
  savingUploadFolder,
  setForm,
  setUploadFolderError,
  uploadFolderError,
}) {
  return (
    <form onSubmit={handleSave} className="settings-main">
      <div className="settings-group">
        <span className="settings-group__label">Monitoramento & Backups</span>
        <div className="settings-list">
          <div className="settings-row">
            <div className="settings-row__info">
              <span className="settings-row__title">
                Detecção automática de jogos
              </span>
              <p className="settings-row__desc">
                Contabiliza o tempo mesmo se o jogo for iniciado pela Steam, Epic ou Explorer.
              </p>
            </div>
            <div className="settings-row__control">
              <label className="toggle-switch">
                <input
                  type="checkbox"
                  checked={form.autoDetectGames}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      autoDetectGames: e.target.checked,
                    }))
                  }
                />
                <span className="toggle-slider" />
              </label>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row__info">
              <span className="settings-row__title">
                Backup automático de saves ao fechar
              </span>
              <p className="settings-row__desc">
                Envia saves não-Steam compactados para a nuvem quando houver novo progresso.
              </p>
            </div>
            <div className="settings-row__control">
              <label className="toggle-switch">
                <input
                  type="checkbox"
                  checked={form.autoBackupSaves}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      autoBackupSaves: e.target.checked,
                    }))
                  }
                />
                <span className="toggle-slider" />
              </label>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row__info">
              <label
                className="settings-row__title"
                htmlFor="maxSaveBackupsPerGame"
              >
                Versões de save mantidas por jogo
              </label>
              <p className="settings-row__desc">
                Versões mais antigas são removidas automaticamente (padrão: 5).
              </p>
            </div>
            <div className="settings-row__control">
              <input
                id="maxSaveBackupsPerGame"
                type="number"
                min="1"
                max="25"
                className="settings-input settings-input--sm"
                value={form.maxSaveBackupsPerGame}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    maxSaveBackupsPerGame: parseInt(e.target.value, 10) || 5,
                  }))
                }
              />
            </div>
          </div>
        </div>
      </div>

      <div className="settings-group">
        <span className="settings-group__label">
          Transferência de Arquivos (Celular → PC)
        </span>
        <div className="settings-list">
          <div className="settings-row settings-row--stack-mobile">
            <div className="settings-row__info">
              <label className="settings-row__title" htmlFor="uploadFolder">
                Pasta de destino no PC
              </label>
              <p className="settings-row__desc">
                Deixe em branco para usar <code>Downloads\GameLauncher</code> (criada automaticamente).
              </p>
            </div>
            <div className="settings-row__control" style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
              <input
                id="uploadFolder"
                type="text"
                className="settings-input settings-input--wide"
                placeholder="C:\ProgramData\GameLauncher\Downloads"
                value={form.uploadFolder}
                onChange={(e) => {
                  setUploadFolderError("");
                  setForm((prev) => ({
                    ...prev,
                    uploadFolder: e.target.value,
                  }));
                }}
              />
              <button
                type="button"
                className="btn btn-secondary"
                disabled={savingUploadFolder}
                onClick={handleSaveUploadFolder}
              >
                {savingUploadFolder ? "Salvando..." : "Salvar pasta"}
              </button>
            </div>
            {uploadFolderError && (
              <p className="settings-sync-notice settings-sync-notice--error" style={{ marginTop: "0.45rem", fontSize: "0.82rem", width: "100%" }}>
                {uploadFolderError}
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="settings-group">
        <span className="settings-group__label">Controle & Processos</span>
        <div className="settings-list">
          <div className="settings-row">
            <div className="settings-row__info">
              <label className="settings-row__title" htmlFor="monitorInterval">
                Intervalo do monitor (s)
              </label>
              <p className="settings-row__desc">
                Frequência de verificação de processos ativos no PC (recomendado: 8s).
              </p>
            </div>
            <div className="settings-row__control">
              <input
                id="monitorInterval"
                type="number"
                min="2"
                max="60"
                className="settings-input settings-input--sm"
                value={form.monitorIntervalSec}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    monitorIntervalSec: parseInt(e.target.value, 10) || 8,
                  }))
                }
              />
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row__info">
              <label className="settings-row__title" htmlFor="volumeStep">
                Passo de volume (%)
              </label>
              <p className="settings-row__desc">
                Incremento aplicado ao ajustar o volume do PC pelo controle remoto.
              </p>
            </div>
            <div className="settings-row__control">
              <input
                id="volumeStep"
                type="number"
                min="1"
                max="20"
                className="settings-input settings-input--sm"
                value={form.volumeStep}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    volumeStep: parseInt(e.target.value, 10) || 3,
                  }))
                }
              />
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row__info">
              <label className="settings-row__title" htmlFor="touchpadSensitivity">
                Sensibilidade do touchpad virtual
              </label>
              <p className="settings-row__desc">
                Velocidade do cursor ao usar a tela do celular como mouse (0.5 a 5.0).
              </p>
            </div>
            <div className="settings-row__control">
              <input
                id="touchpadSensitivity"
                type="number"
                step="0.1"
                min="0.5"
                max="5.0"
                className="settings-input settings-input--sm"
                value={form.touchpadSensitivity}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    touchpadSensitivity: parseFloat(e.target.value) || 2.1,
                  }))
                }
              />
            </div>
          </div>

          <div className="settings-row settings-row--stack-mobile">
            <div className="settings-row__info">
              <label className="settings-row__title" htmlFor="defaultCloseMode">
                Método padrão de fechamento
              </label>
              <p className="settings-row__desc">
                Como o servidor encerra jogos em execução ao tocar em Fechar.
              </p>
            </div>
            <div className="settings-row__control">
              <select
                id="defaultCloseMode"
                className="settings-select"
                value={form.defaultCloseMode}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    defaultCloseMode: e.target.value,
                  }))
                }
              >
                <option value="force">Forçar imediato (taskkill /F)</option>
                <option value="soft">Fechamento suave (WM_CLOSE)</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      {appUpdate && appUpdate.selfUpdateEnabled && (
        <div className="settings-group">
          <span className="settings-group__label">
            Atualizações do Aplicativo (APK)
          </span>
          <div className="settings-list">
            <div className="settings-row settings-row--stack-mobile">
              <div className="settings-row__info">
                <div className="settings-row__title-line">
                  <span className="settings-row__title">
                    {appUpdate.hasUpdate
                      ? `Nova versão v${appUpdate.updateInfo?.latestVersion} disponível`
                      : `Versão instalada: v${appUpdate.installedVersion}`}
                  </span>
                  <span
                    className={`settings-badge ${
                      appUpdate.hasUpdate
                        ? "settings-badge--warn"
                        : "settings-badge--ok"
                    }`}
                  >
                    <span className="settings-badge__dot" />
                    {appUpdate.hasUpdate ? "Atualização" : "Atualizado"}
                  </span>
                </div>
                <p className="settings-row__desc">
                  {appUpdate.hasUpdate
                    ? `Versão atual: v${appUpdate.installedVersion} → v${appUpdate.updateInfo?.latestVersion}`
                    : appUpdate.lastCheckedAt
                      ? `Última verificação: ${new Date(
                          appUpdate.lastCheckedAt
                        ).toLocaleString("pt-BR")}`
                      : "Verifica novas versões no GitHub Releases com validação SHA-256."}
                </p>
              </div>
              <div className="settings-row__control">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={appUpdate.isBusy}
                  onClick={() => {
                    fireHaptic(15);
                    appUpdate.checkForUpdates({
                      force: true,
                      silent: false,
                      openIfAvailable: true,
                    });
                  }}
                >
                  {appUpdate.status === "checking" ? (
                    <Loader2 size={15} className="spin" />
                  ) : (
                    <RefreshCw size={15} />
                  )}
                  <span>
                    {appUpdate.status === "checking"
                      ? "Verificando…"
                      : "Buscar Atualizações"}
                  </span>
                </button>

                {appUpdate.hasUpdate && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={appUpdate.isBusy}
                    onClick={() => {
                      fireHaptic(15);
                      appUpdate.openSheet();
                    }}
                  >
                    <Download size={15} />
                    <span>Atualizar</span>
                  </button>
                )}
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row__info">
                <span className="settings-row__title">
                  Buscar atualizações automaticamente
                </span>
                <p className="settings-row__desc">
                  Verifica silenciosamente ao abrir o aplicativo e avisa quando houver nova versão.
                </p>
              </div>
              <div className="settings-row__control">
                <label className="toggle-switch">
                  <input
                    type="checkbox"
                    checked={appUpdate.autoCheckEnabled}
                    onChange={(e) => appUpdate.toggleAutoCheck(e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="settings-save-bar">
        <button type="button" className="btn btn-secondary" onClick={onBack}>
          Cancelar
        </button>
        <button type="submit" className="btn btn-primary" disabled={saving}>
          {saving ? <Loader2 size={16} className="spin" /> : <Save size={16} />}
          <span>{saving ? "Salvando alterações..." : "Salvar configurações"}</span>
        </button>
      </div>
    </form>
  
  );
}
