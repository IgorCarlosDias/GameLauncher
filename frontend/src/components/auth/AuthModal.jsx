import React, { useState, useEffect, useRef, useCallback } from "react";
import { Loader2, Radar, Server, Wifi, X } from "lucide-react";
import { DEFAULT_API_PORT, getServerConfig, setServerConfig } from "../../api";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { discoverLocalServers } from "../../lib/discovery";
import { haptic } from "../../lib/haptics";
import { syncLearnedWolConfig } from "../../lib/wol";

/**
 * Modal de conexão automática com o PC Host na rede local.
 * Identifica automaticamente IP, porta e MAC (Wake-on-LAN) diretamente do servidor.
 */
export default function AuthModal({ open, canDismiss = false, onClose, onAuthenticated }) {
  const [scanning, setScanning] = useState(false);
  const [scanPercent, setScanPercent] = useState(0);
  const [discoveredServers, setDiscoveredServers] = useState([]);
  const [statusMessage, setStatusMessage] = useState("");
  const scanAbortRef = useRef(null);

  useEscapeKey(Boolean(open && canDismiss && onClose), () => {
    onClose?.();
  });

  const connectToServer = useCallback(
    (srv) => {
      if (!srv?.ip) return;
      haptic.confirm();
      setServerConfig({
        protocol: srv.protocol || "http:",
        host: srv.ip,
        port: String(srv.port || DEFAULT_API_PORT),
      });
      if (srv.wol?.mac) {
        syncLearnedWolConfig(srv.wol);
      }
      onAuthenticated?.({ token: "" });
    },
    [onAuthenticated]
  );

  const handleDiscoverServers = useCallback(async () => {
    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;

    setScanning(true);
    setScanPercent(0);
    setStatusMessage("");
    setDiscoveredServers([]);

    try {
      const cfg = getServerConfig();
      const results = await discoverLocalServers({
        preferredHost: cfg.host || "",
        port: cfg.port || DEFAULT_API_PORT,
        signal: controller.signal,
        onFound: (_srv, all) => {
          setDiscoveredServers(all);
        },
        onProgress: ({ percent }) => {
          setScanPercent(percent);
        },
      });

      if (controller.signal.aborted) return;

      setDiscoveredServers(results);
      if (results.length === 1) {
        connectToServer(results[0]);
      } else if (results.length === 0) {
        setStatusMessage(
          "Nenhum servidor GameLauncher encontrado na rede. Verifique se o PC está ligado na mesma rede Wi-Fi e tente novamente."
        );
      }
    } finally {
      if (scanAbortRef.current === controller) {
        scanAbortRef.current = null;
      }
      setScanning(false);
    }
  }, [connectToServer]);

  useEffect(() => {
    if (!open) {
      scanAbortRef.current?.abort();
      return;
    }
    handleDiscoverServers();
    return () => {
      scanAbortRef.current?.abort();
    };
  }, [open, handleDiscoverServers]);

  if (!open) return null;

  return (
    <div
      className="auth-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      onClick={(e) => {
        if (canDismiss && e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className="auth-modal-card">
        {canDismiss && onClose && (
          <button
            type="button"
            className="icon-btn auth-modal-close-btn"
            onClick={onClose}
            aria-label="Fechar janela de conexão"
          >
            <X size={18} />
          </button>
        )}

        <div className="auth-modal-icon-wrap" aria-hidden="true">
          <Wifi size={24} />
        </div>

        <h2 id="auth-modal-title" className="auth-modal-title">
          Conectando ao PC Host
        </h2>

        <p className="auth-modal-desc">
          O GameLauncher identifica automaticamente seu computador na rede e sincroniza o IP e o endereço MAC (Wake-on-LAN).
        </p>

        <div className="auth-modal-form">
          {discoveredServers.length > 0 && (
            <div className="auth-field-block" style={{ gap: "0.5rem" }}>
              {discoveredServers.map((srv) => (
                <button
                  key={`${srv.ip}:${srv.port}`}
                  type="button"
                  className="btn btn-primary btn-block"
                  style={{ justifyContent: "space-between", textAlign: "left" }}
                  onClick={() => connectToServer(srv)}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "0.45rem" }}>
                    <Server size={15} />
                    <strong>{srv.hostname}</strong>
                  </span>
                  <span style={{ fontSize: "0.78rem", opacity: 0.9 }}>
                    {srv.ip} {srv.wol?.mac ? "• MAC OK" : ""}
                  </span>
                </button>
              ))}
            </div>
          )}

          {statusMessage && (
            <div className="auth-modal-error" role="alert">
              {statusMessage}
            </div>
          )}

          <button
            type="button"
            className="btn btn-secondary btn-block auth-submit-btn"
            onClick={handleDiscoverServers}
            disabled={scanning}
          >
            {scanning ? (
              <>
                <Loader2 size={16} className="spin" />
                <span>Procurando PC na rede... {scanPercent}%</span>
              </>
            ) : (
              <>
                <Radar size={16} />
                <span>Procurar Servidor Novamente</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
