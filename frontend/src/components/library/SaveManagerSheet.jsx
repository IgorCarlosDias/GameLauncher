import { useEffect, useState, useCallback } from "react";
import {
  CloudUpload,
  CloudDownload,
  FolderSearch,
  Check,
  Copy,
  RefreshCw,
  Trash2,
  Loader2,
  AlertTriangle,
  HardDrive,
  Settings,
} from "lucide-react";
import Sheet from "../ui/Sheet";
import ConfirmDialog from "../ui/ConfirmDialog";
import { errorMessage, gamesApi } from "../../api";
import { useToast } from "../../hooks/useToast";
import { formatBytes, formatDateTime } from "../../lib/format";
import { haptic } from "../../lib/haptics";

/**
 * Gerenciador de Cloud Saves (Supabase Storage) para jogos não-Steam:
 * detecção automática de pasta, upload manual/automático, histórico de versões e restauração segura.
 */
export default function SaveManagerSheet({
  game,
  running = false,
  onClose,
  onUpdated,
  onOpenSupabaseSettings,
}) {
  const toast = useToast();
  const open = Boolean(game);
  const gameId = game?.id;

  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState(""); // '' | 'detect' | 'saveConfig' | 'backup' | 'restore' | 'delete'
  const [savePathInput, setSavePathInput] = useState("");
  const [autoBackup, setAutoBackup] = useState(true);
  const [candidates, setCandidates] = useState([]);
  const [backups, setBackups] = useState([]);
  const [storageStatus, setStorageStatus] = useState(null);
  const [setupSql, setSetupSql] = useState("");
  const [copiedSql, setCopiedSql] = useState(false);

  const [confirmRestore, setConfirmRestore] = useState(null); // null | backup obj | 'latest'
  const [confirmDelete, setConfirmDelete] = useState(null); // null | backup obj

  const loadSaveDetails = useCallback(
    async (id) => {
      if (!id) return;
      setLoading(true);
      setCopiedSql(false);
      try {
        const res = await gamesApi.getSaves(id);
        if (res?.success) {
          setSavePathInput(res.savePath || res.effectiveSavePath || "");
          setAutoBackup(res.saveAutoBackup !== false);
          setCandidates(res.candidates || []);
          setBackups(res.backups || []);
          setStorageStatus(res.storageStatus || null);
          setSetupSql(res.setupSql || "");
        }
      } catch (err) {
        toast.show(errorMessage(err, "Erro ao carregar dados de Cloud Save"), "error");
      } finally {
        setLoading(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    if (!gameId) return;
    loadSaveDetails(gameId);
  }, [gameId, loadSaveDetails]);

  async function handleDetect() {
    if (!gameId) return;
    haptic.tap();
    setBusyAction("detect");
    try {
      const res = await gamesApi.detectSavePath(gameId, false);
      setCandidates(res?.candidates || []);
      if (res?.bestPath) {
        setSavePathInput(res.bestPath);
        toast.show("Pasta de save localizada automaticamente!", "success");
      } else {
        toast.show("Nenhuma pasta encontrada automaticamente. Informe o caminho abaixo.", "info");
      }
    } catch (err) {
      toast.show(errorMessage(err, "Falha ao detectar pasta de save"), "error");
    } finally {
      setBusyAction("");
    }
  }

  async function handleSaveConfig(nextAuto = autoBackup, nextPath = savePathInput) {
    if (!gameId) return;
    haptic.confirm();
    setBusyAction("saveConfig");
    try {
      const res = await gamesApi.update(gameId, {
        savePath: nextPath.trim(),
        saveAutoBackup: Boolean(nextAuto),
      });
      if (res?.success) {
        toast.show("Configuração de save atualizada!", "success");
        onUpdated?.();
      }
    } catch (err) {
      toast.show(errorMessage(err, "Caminho inválido para pasta de save"), "error");
    } finally {
      setBusyAction("");
    }
  }

  async function handleBackupNow(force = false) {
    if (!gameId) return;
    haptic(35);
    setBusyAction("backup");
    try {
      // Se o usuário editou o caminho no campo, persiste antes do backup
      if (savePathInput.trim() && savePathInput.trim() !== (game?.savePath || "")) {
        await gamesApi.update(gameId, {
          savePath: savePathInput.trim(),
          saveAutoBackup: autoBackup,
        });
      }

      const res = await gamesApi.backupSave(gameId, { force });
      if (res?.skipped) {
        toast.show(res.message || "O save na nuvem já está atualizado!", "info");
      } else if (res?.success) {
        toast.show(
          `☁️ Backup salvo na nuvem (${formatBytes(res.backup?.fileSize || 0)})!`,
          "success"
        );
        await loadSaveDetails(gameId);
        onUpdated?.();
      }
    } catch (err) {
      const data = err?.response?.data;
      if (data?.setupSql) setSetupSql(data.setupSql);
      toast.show(errorMessage(err, "Erro ao enviar save para o Supabase"), "error");
    } finally {
      setBusyAction("");
    }
  }

  async function executeRestore(target) {
    if (!gameId) return;
    const backupId = target && target !== "latest" ? target.id : null;
    setConfirmRestore(null);
    haptic.heavy();
    setBusyAction("restore");
    try {
      if (savePathInput.trim() && savePathInput.trim() !== (game?.savePath || "")) {
        await gamesApi.update(gameId, { savePath: savePathInput.trim() });
      }
      const res = await gamesApi.restoreSave(gameId, { backupId });
      if (res?.success) {
        toast.show(
          `📥 Save restaurado com sucesso (${res.restoredFiles} arquivos)!`,
          "success"
        );
        await loadSaveDetails(gameId);
        onUpdated?.();
      }
    } catch (err) {
      toast.show(errorMessage(err, "Falha ao restaurar save da nuvem"), "error");
    } finally {
      setBusyAction("");
    }
  }

  async function executeDelete(backup) {
    if (!gameId || !backup) return;
    setConfirmDelete(null);
    haptic.tap();
    setBusyAction("delete");
    try {
      await gamesApi.deleteSaveBackup(gameId, backup.id);
      toast.show("Versão de backup removida da nuvem", "info");
      await loadSaveDetails(gameId);
      onUpdated?.();
    } catch (err) {
      toast.show(errorMessage(err, "Erro ao excluir backup"), "error");
    } finally {
      setBusyAction("");
    }
  }

  async function handleCopySql() {
    let sqlText = setupSql;
    if (!sqlText) {
      try {
        const res = await gamesApi.getSavesSetup();
        sqlText = res?.sql || "";
        setSetupSql(sqlText);
      } catch {
        // Ignora
      }
    }
    if (!sqlText) return;
    try {
      await navigator.clipboard.writeText(sqlText);
      setCopiedSql(true);
      toast.show("Script SQL copiado! Cole no SQL Editor do Supabase e clique em Run.", "success");
      setTimeout(() => setCopiedSql(false), 3000);
    } catch {
      toast.show("Não foi possível copiar automaticamente. Veja backend/supabase_game_saves.sql", "warning");
    }
  }

  const storageReady = Boolean(storageStatus?.ready);

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        title="Saves na Nuvem"
        subtitle={game?.name || ""}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setConfirmRestore("latest")}
              disabled={Boolean(busyAction) || loading || running || backups.length === 0 || !storageReady}
              title={running ? "Feche o jogo antes de restaurar" : "Baixar último save da nuvem"}
            >
              {busyAction === "restore" ? <Loader2 size={16} className="spin" /> : <CloudDownload size={16} />}
              Restaurar
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => handleBackupNow(false)}
              disabled={Boolean(busyAction) || loading || !storageReady}
            >
              {busyAction === "backup" ? <Loader2 size={16} className="spin" /> : <CloudUpload size={16} />}
              {busyAction === "backup" ? "Enviando…" : "Fazer Backup"}
            </button>
          </>
        }
      >
        {loading ? (
          <div className="save-sheet-loading">
            <Loader2 size={22} className="spin" />
            <span>Verificando saves locais e na nuvem…</span>
          </div>
        ) : (
          <div className="form-stack">
            {/* Aviso caso o Supabase não esteja configurado ou falte rodar o SQL do bucket */}
            {storageStatus && !storageStatus.ready && (
              <div className="save-alert-box">
                <div className="save-alert-box__header">
                  <AlertTriangle size={18} />
                  <strong>
                    {storageStatus.needSetupSql
                      ? "Configuração inicial do Bucket no Supabase"
                      : "Supabase Cloud pendente"}
                  </strong>
                </div>
                <p>{storageStatus.error}</p>
                <div className="save-alert-box__actions">
                  {storageStatus.needSetupSql ? (
                    <>
                      <button type="button" className="btn btn-primary btn-sm" onClick={handleCopySql}>
                        {copiedSql ? <Check size={15} /> : <Copy size={15} />}
                        {copiedSql ? "SQL Copiado!" : "Copiar Script SQL"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => loadSaveDetails(gameId)}
                      >
                        <RefreshCw size={15} /> Já executei, verificar
                      </button>
                    </>
                  ) : (
                    onOpenSupabaseSettings && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          onClose();
                          onOpenSupabaseSettings();
                        }}
                      >
                        <Settings size={15} /> Abrir Configurações Supabase
                      </button>
                    )
                  )}
                </div>
              </div>
            )}

            {running && (
              <div className="save-running-hint">
                ⚡ Jogo em execução: o backup automático será enviado assim que o jogo for fechado.
              </div>
            )}

            {/* Caminho local da pasta de save */}
            <div className="field">
              <span className="field__label">Pasta local do save no PC</span>
              <div className="field__row">
                <input
                  className="field__input"
                  value={savePathInput}
                  onChange={(e) => setSavePathInput(e.target.value)}
                  placeholder="Ex.: C:\Users\...\Saved\SaveGames"
                  autoComplete="off"
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-icon-only"
                  onClick={handleDetect}
                  disabled={Boolean(busyAction)}
                  title="Detectar pasta de save automaticamente"
                  aria-label="Detectar pasta de save automaticamente"
                >
                  {busyAction === "detect" ? (
                    <Loader2 size={18} className="spin" />
                  ) : (
                    <FolderSearch size={18} />
                  )}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-icon-only"
                  onClick={() => handleSaveConfig(autoBackup, savePathInput)}
                  disabled={Boolean(busyAction)}
                  title="Salvar caminho"
                  aria-label="Salvar caminho"
                >
                  {busyAction === "saveConfig" ? (
                    <Loader2 size={18} className="spin" />
                  ) : (
                    <Check size={18} />
                  )}
                </button>
              </div>
            </div>

            {/* Sugestões detectadas no PC */}
            {candidates.length > 0 && (
              <div className="save-candidates">
                <span className="field__label">Pastas detectadas no PC ({candidates.length})</span>
                <div className="save-candidates__list">
                  {candidates.map((cand) => {
                    const selected =
                      savePathInput.trim().toLowerCase() === cand.path.toLowerCase();
                    return (
                      <button
                        key={cand.path}
                        type="button"
                        className={`save-candidate-item${selected ? " is-selected" : ""}`}
                        onClick={() => {
                          setSavePathInput(cand.path);
                          handleSaveConfig(autoBackup, cand.path);
                        }}
                      >
                        <div className="save-candidate-item__top">
                          <strong>{cand.label}</strong>
                          <span>
                            {cand.fileCount} arq • {formatBytes(cand.totalSize)}
                          </span>
                        </div>
                        <small>{cand.path}</small>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Toggle de backup automático ao fechar */}
            <div className="save-toggle-row">
              <div>
                <strong>Backup automático ao fechar</strong>
                <small>Compacta e envia para o Supabase sempre que houver novo progresso</small>
              </div>
              <label className="toggle-switch">
                <input
                  type="checkbox"
                  checked={autoBackup}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setAutoBackup(next);
                    handleSaveConfig(next, savePathInput);
                  }}
                />
                <span className="toggle-slider" />
              </label>
            </div>

            {/* Histórico de Backups na Nuvem */}
            <div className="save-history">
              <div className="save-history__header">
                <span className="field__label">Versões salvas na nuvem ({backups.length})</span>
                {backups.length > 0 && storageReady && (
                  <button
                    type="button"
                    className="save-link-btn"
                    onClick={() => handleBackupNow(true)}
                    disabled={Boolean(busyAction)}
                  >
                    Forçar novo ponto
                  </button>
                )}
              </div>

              {backups.length === 0 ? (
                <div className="save-empty-state">
                  <HardDrive size={22} />
                  <p>Nenhum backup enviado para este jogo ainda.</p>
                </div>
              ) : (
                <div className="save-history__list">
                  {backups.map((b, index) => (
                    <div key={b.id || b.storagePath} className="save-backup-card">
                      <div className="save-backup-card__info">
                        <div className="save-backup-card__title">
                          <strong>{formatDateTime(b.createdAt)}</strong>
                          {index === 0 && <span className="save-badge save-badge--latest">Mais recente</span>}
                          <span className="save-badge">
                            {b.source === "auto" ? "Auto" : "Manual"}
                          </span>
                        </div>
                        <small>
                          {formatBytes(b.fileSize)} ZIP ({b.fileCount} arqs)
                          {b.deviceName ? ` • ${b.deviceName}` : ""}
                          {b.partCount > 1 ? ` • ${b.partCount} partes` : ""}
                        </small>
                      </div>
                      <div className="save-backup-card__actions">
                        <button
                          type="button"
                          className="icon-btn icon-btn--ghost"
                          disabled={Boolean(busyAction) || running}
                          onClick={() => setConfirmRestore(b)}
                          title="Restaurar esta versão"
                          aria-label="Restaurar esta versão"
                        >
                          <CloudDownload size={17} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn icon-btn--ghost"
                          disabled={Boolean(busyAction)}
                          onClick={() => setConfirmDelete(b)}
                          title="Excluir versão"
                          aria-label="Excluir versão"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Sheet>

      <ConfirmDialog
        open={Boolean(confirmRestore)}
        title="📥 Restaurar save da nuvem?"
        message={
          confirmRestore === "latest"
            ? `O save mais recente de "${game?.name}" (${formatDateTime(backups[0]?.createdAt)}) será baixado e extraído no PC. Uma cópia de segurança local do save atual será guardada automaticamente antes de sobrescrever.`
            : `Deseja restaurar a versão de ${formatDateTime(confirmRestore?.createdAt)} para "${game?.name}"? Uma cópia preventiva do save atual será criada antes da extração.`
        }
        confirmLabel="Restaurar save"
        cancelLabel="Cancelar"
        onConfirm={() => executeRestore(confirmRestore)}
        onCancel={() => setConfirmRestore(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title="🗑️ Excluir backup da nuvem?"
        message={`Remover permanentemente o backup de ${formatDateTime(confirmDelete?.createdAt)} do Supabase Storage?`}
        confirmLabel="Excluir"
        cancelLabel="Cancelar"
        tone="danger"
        onConfirm={() => executeDelete(confirmDelete)}
        onCancel={() => setConfirmDelete(null)}
      />
    </>
  );
}
