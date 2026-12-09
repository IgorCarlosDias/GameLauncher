import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  X,
} from "lucide-react";
import Sheet from "../ui/Sheet";
import { formatBytes } from "../../lib/appUpdater";
import { haptic } from "../../lib/haptics";

/** Títulos de release ainda publicados com o nome antigo são exibidos com a marca atual. */
function displayReleaseTitle(rawTitle, latestVersion) {
  const title = String(rawTitle || "").trim();
  if (!title) return `SyncRemote PC v${latestVersion}`;
  return title.replace(/game\s*launcher(\s+remote)?/gi, "SyncRemote PC");
}

function formatPublishedDate(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleDateString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
  } catch {
    return "";
  }
}

function parseNotesLines(raw) {
  return String(raw || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 18);
}

/**
 * Sheet modal para exibir detalhes da nova versão do APK, progresso real de download,
 * verificação criptográfica SHA-256 e fluxo guiado de permissão do Android.
 */
export default function UpdateSheet({ appUpdate }) {
  if (!appUpdate) return null;

  const {
    isNative,
    installedVersion,
    status,
    updateInfo,
    progress,
    error,
    sheetOpen,
    startUpdate,
    cancelUpdate,
    openPermissionSettings,
    retryInstallPending,
    dismissUpdate,
    closeSheet,
  } = appUpdate;

  const latestVersion = updateInfo?.latestVersion || installedVersion;
  const sizeLabel = formatBytes(updateInfo?.sizeBytes);
  const publishedLabel = formatPublishedDate(updateInfo?.publishedAt);
  const noteLines = parseNotesLines(updateInfo?.releaseNotes);

  const isDownloading = status === "downloading" || status === "verifying";
  const isPermissionRequired = status === "permission_required";
  const isInstalling = status === "installing";
  const pct = progress?.progress >= 0 ? Math.min(100, Math.round(progress.progress)) : null;

  const footer = (
    <div className="update-sheet__footer">
      {isDownloading ? (
        <button
          type="button"
          className="btn btn-danger-soft btn-block"
          onClick={() => {
            haptic.tap();
            cancelUpdate();
          }}
        >
          <X size={16} />
          <span>Cancelar download</span>
        </button>
      ) : isPermissionRequired ? (
        <>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              haptic.tap();
              retryInstallPending();
            }}
          >
            <RefreshCw size={15} />
            <span>Tentar instalar</span>
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              haptic.tap();
              openPermissionSettings();
            }}
          >
            <ExternalLink size={15} />
            <span>Autorizar no Android</span>
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              haptic.tap();
              dismissUpdate();
            }}
          >
            Mais tarde
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              haptic.tap();
              startUpdate();
            }}
          >
            <Download size={16} />
            <span>
              {isInstalling
                ? "Abrir instalador novamente"
                : isNative
                  ? "Baixar e Instalar"
                  : "Baixar APK"}
            </span>
          </button>
        </>
      )}
    </div>
  );

  return (
    <Sheet
      open={sheetOpen}
      onClose={isDownloading ? () => {} : closeSheet}
      title="Atualização Disponível"
      subtitle={displayReleaseTitle(updateInfo?.releaseTitle, latestVersion)}
      footer={footer}
      className="update-sheet"
    >
      {/* Comparativo de Versões */}
      <div className="update-sheet__hero">
        <div className="update-sheet__icon">
          <Smartphone size={20} aria-hidden="true" />
        </div>
        <div className="update-sheet__versions">
          <div className="update-sheet__version-flow">
            <span className="update-version-chip update-version-chip--old">
              v{installedVersion}
            </span>
            <ArrowRight size={14} className="update-version-arrow" aria-hidden="true" />
            <span className="update-version-chip update-version-chip--new">
              v{latestVersion}
            </span>
          </div>
          <div className="update-sheet__meta">
            {sizeLabel && <span>{sizeLabel}</span>}
            {publishedLabel && <span>• {publishedLabel}</span>}
            {updateInfo?.sha256 && (
              <span className="update-sheet__sha-badge" title={`SHA-256: ${updateInfo.sha256}`}>
                <ShieldCheck size={12} aria-hidden="true" />
                SHA-256
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Progresso de Download / Verificação */}
      {isDownloading && (
        <div className="update-progress" role="status" aria-live="polite">
          <div className="update-progress__head">
            <span className="update-progress__label">
              <Loader2 size={14} className="spin" aria-hidden="true" />
              {status === "verifying"
                ? "Verificando integridade SHA-256…"
                : "Baixando pacote APK…"}
            </span>
            <span className="update-progress__pct">
              {pct !== null ? `${pct}%` : formatBytes(progress?.downloadedBytes) || "…"}
            </span>
          </div>
          <div className="update-progress__track">
            <div
              className={`update-progress__fill${pct === null ? " is-indeterminate" : ""}`}
              style={pct !== null ? { width: `${pct}%` } : undefined}
            />
          </div>
          {progress?.downloadedBytes > 0 && (
            <div className="update-progress__bytes">
              {formatBytes(progress.downloadedBytes)}
              {progress.totalBytes > 0 ? ` de ${formatBytes(progress.totalBytes)}` : ""}
            </div>
          )}
        </div>
      )}

      {/* Aviso guiado de permissão Android 8+ */}
      {isPermissionRequired && (
        <div className="update-alert update-alert--warning" role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <div>
            <strong>Permissão necessária no Android</strong>
            <p>
              O APK já foi baixado e validado com SHA-256. Toque em{" "}
              <strong>Autorizar no Android</strong> e ative{" "}
              <em>“Permitir desta fonte”</em>. Ao voltar para o app, o instalador abrirá
              automaticamente.
            </p>
          </div>
        </div>
      )}

      {/* Confirmação de instalador aberto */}
      {isInstalling && (
        <div className="update-alert update-alert--success" role="status">
          <CheckCircle2 size={18} aria-hidden="true" />
          <div>
            <strong>Instalador do Android aberto</strong>
            <p>
              Confirme <strong>Atualizar</strong> na tela do sistema. Seu IP, token e
              configurações locais serão preservados.
            </p>
          </div>
        </div>
      )}

      {/* Erro */}
      {error && status === "error" && (
        <div className="update-alert update-alert--error" role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <div>
            <strong>Não foi possível concluir a atualização</strong>
            <p>{error}</p>
          </div>
        </div>
      )}

      {/* Novidades da Release */}
      <div className="update-notes">
        <div className="update-notes__title">Novidades desta versão</div>
        {noteLines.length > 0 ? (
          <ul className="update-notes__list">
            {noteLines.map((line, idx) => (
              <li key={idx}>{line.replace(/^[-*#]+\s*/, "")}</li>
            ))}
          </ul>
        ) : (
          <p className="update-notes__empty">
            Melhorias de estabilidade, correções e recursos mais recentes do SyncRemote PC.
          </p>
        )}
      </div>
    </Sheet>
  );
}
