import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  CheckCircle2,
  FolderOpen,
  Loader2,
  Trash2,
  Upload,
  X,
  XCircle,
  File as FileIcon,
} from "lucide-react";
import { systemApi } from "../../api";
import { useToast } from "../../hooks/useToast";
import { haptic } from "../../lib/haptics";

function formatBytes(bytes = 0) {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 10 || idx === 0 ? Math.round(value) : value.toFixed(1)} ${units[idx]}`;
}

export default function FileTransferCard({ pcOnline }) {
  const toast = useToast();
  const inputRef = useRef(null);
  const abortRef = useRef(null);

  const [destFolder, setDestFolder] = useState("");
  const [queue, setQueue] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    if (!pcOnline) return;
    let active = true;
    systemApi
      .getFileTransferConfig()
      .then((res) => {
        if (active && res?.uploadFolder) {
          setDestFolder(res.uploadFolder);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [pcOnline]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const addFiles = useCallback((fileList) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    haptic.tap();
    const newItems = files.map((file) => ({
      id: `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2, 7)}`,
      file,
      name: file.name,
      size: file.size,
      status: "pending", // pending | uploading | done | error | cancelled
      progress: 0,
      savedName: "",
      error: "",
    }));
    setQueue((prev) => [...prev, ...newItems]);
  }, []);

  function handleInputChange(e) {
    addFiles(e.target.files);
    e.target.value = "";
  }

  function handleDrop(e) {
    e.preventDefault();
    setDragOver(false);
    if (!pcOnline || uploading) return;
    addFiles(e.dataTransfer?.files);
  }

  function removeItem(id) {
    if (uploading) return;
    haptic.tap();
    setQueue((prev) => prev.filter((item) => item.id !== id));
  }

  function clearFinished() {
    haptic.tap();
    setQueue((prev) => prev.filter((item) => item.status === "pending" || item.status === "uploading"));
  }

  function handleCancelUpload() {
    haptic.tap();
    abortRef.current?.abort();
  }

  async function handleStartUpload() {
    if (!pcOnline || uploading) return;
    const pendingItems = queue.filter((item) => item.status === "pending" || item.status === "error" || item.status === "cancelled");
    if (!pendingItems.length) return;

    haptic.select();
    setUploading(true);
    let successCount = 0;
    let cancelled = false;

    for (const item of pendingItems) {
      if (cancelled) break;

      const controller = new AbortController();
      abortRef.current = controller;

      setQueue((prev) =>
        prev.map((q) =>
          q.id === item.id ? { ...q, status: "uploading", progress: 0, error: "" } : q
        )
      );

      try {
        const res = await systemApi.uploadFile(item.file, {
          signal: controller.signal,
          onProgress: ({ percent }) => {
            setQueue((prev) =>
              prev.map((q) => (q.id === item.id ? { ...q, progress: percent } : q))
            );
          },
        });

        successCount += 1;
        if (res?.destDir) {
          setDestFolder(res.destDir);
        }

        setQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? {
                  ...q,
                  status: "done",
                  progress: 100,
                  savedName: res?.fileName || item.name,
                }
              : q
          )
        );
      } catch (err) {
        const isAbort = err?.code === "ERR_CANCELED" || err?.name === "CanceledError" || controller.signal.aborted;
        if (isAbort) {
          cancelled = true;
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id ? { ...q, status: "cancelled", error: "Cancelado" } : q
            )
          );
        } else {
          const msg = err?.response?.data?.message || err?.message || "Falha no envio";
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id ? { ...q, status: "error", error: msg } : q
            )
          );
        }
      } finally {
        abortRef.current = null;
      }
    }

    setUploading(false);

    if (cancelled) {
      toast.show("Transferência cancelada", "info");
    } else if (successCount > 0) {
      toast.show(
        successCount === 1
          ? "1 arquivo enviado para o PC!"
          : `${successCount} arquivos enviados para o PC!`,
        "success"
      );
    }
  }

  const totalBytes = queue.reduce((acc, item) => acc + (item.size || 0), 0);
  const uploadedBytes = queue.reduce((acc, item) => {
    if (item.status === "done") return acc + (item.size || 0);
    if (item.status === "uploading") return acc + Math.round(((item.size || 0) * item.progress) / 100);
    return acc;
  }, 0);
  const overallPercent = totalBytes > 0 ? Math.min(100, Math.round((uploadedBytes / totalBytes) * 100)) : 0;
  const pendingCount = queue.filter(
    (item) => item.status === "pending" || item.status === "error" || item.status === "cancelled"
  ).length;
  const doneCount = queue.filter((item) => item.status === "done").length;

  return (
    <div className="file-transfer-card">
      <div className="file-transfer-dest">
        <FolderOpen size={15} aria-hidden="true" />
        <span className="file-transfer-dest__path" title={destFolder || "Downloads\\GameLauncher"}>
          {destFolder || "Downloads\\GameLauncher"}
        </span>
      </div>

      <input
        ref={inputRef}
        type="file"
        multiple
        className="file-transfer-input-hidden"
        onChange={handleInputChange}
        disabled={!pcOnline || uploading}
      />

      <button
        type="button"
        className={`file-transfer-dropzone${dragOver ? " is-dragover" : ""}`}
        disabled={!pcOnline || uploading}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          if (pcOnline && !uploading) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
      >
        <Upload size={24} aria-hidden="true" />
        <strong>Selecionar arquivos do celular</strong>
        <span>Toque para escolher um ou vários arquivos</span>
      </button>

      {queue.length > 0 && (
        <>
          {uploading && (
            <div className="file-transfer-overall">
              <div className="file-transfer-overall__row">
                <span>Progresso total</span>
                <strong>{overallPercent}%</strong>
              </div>
              <div className="file-transfer-bar">
                <div
                  className="file-transfer-bar__fill"
                  style={{ width: `${overallPercent}%` }}
                />
              </div>
            </div>
          )}

          <ul className="file-transfer-list">
            {queue.map((item) => (
              <li key={item.id} className={`file-transfer-item is-${item.status}`}>
                <div className="file-transfer-item__top">
                  <div className="file-transfer-item__info">
                    <FileIcon size={15} className="file-transfer-item__icon" aria-hidden="true" />
                    <div className="file-transfer-item__meta">
                      <span className="file-transfer-item__name" title={item.savedName || item.name}>
                        {item.savedName || item.name}
                      </span>
                      <span className="file-transfer-item__sub">
                        {formatBytes(item.size)}
                        {item.status === "uploading" && ` • ${item.progress}%`}
                        {item.status === "done" && " • Enviado"}
                        {item.status === "error" && ` • ${item.error}`}
                        {item.status === "cancelled" && " • Cancelado"}
                      </span>
                    </div>
                  </div>

                  <div className="file-transfer-item__action">
                    {item.status === "uploading" && (
                      <Loader2 size={16} className="spin" aria-hidden="true" />
                    )}
                    {item.status === "done" && (
                      <CheckCircle2 size={16} className="file-transfer-ok" aria-hidden="true" />
                    )}
                    {(item.status === "error" || item.status === "cancelled") && (
                      <XCircle size={16} className="file-transfer-err" aria-hidden="true" />
                    )}
                    {!uploading && (
                      <button
                        type="button"
                        className="file-transfer-remove"
                        onClick={() => removeItem(item.id)}
                        aria-label={`Remover ${item.name}`}
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>

                {(item.status === "uploading" || item.status === "done") && (
                  <div className="file-transfer-bar file-transfer-bar--sm">
                    <div
                      className={`file-transfer-bar__fill${item.status === "done" ? " is-done" : ""}`}
                      style={{ width: `${item.progress}%` }}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>

          <div className="file-transfer-actions">
            {uploading ? (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={handleCancelUpload}
              >
                <X size={15} aria-hidden="true" />
                <span>Cancelar</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!pcOnline || pendingCount === 0}
                  onClick={handleStartUpload}
                >
                  <Upload size={15} aria-hidden="true" />
                  <span>
                    Enviar {pendingCount > 0 ? `(${pendingCount})` : ""}
                  </span>
                </button>
                {doneCount > 0 && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={clearFinished}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    <span>Limpar enviados</span>
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
