import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  KeyRound,
  Loader2,
  LogOut,
  Plus,
  Radar,
  Server,
  X,
} from "lucide-react";
import { DEFAULT_API_PORT, getServerConfig } from "../../api";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { discoverLocalServers } from "../../lib/discovery";
import { haptic } from "../../lib/haptics";
import {
  claimPairingCode,
  getCloudSession,
  isCloudAuthConfigured,
  isHostOnlineRecently,
  listLinkedHosts,
  signInWithGoogle,
  signInWithSteam,
  signOutCloud,
} from "../../lib/supabaseCloud";
import { resetWebSocketSession } from "../../hooks/useWebSocket";
import {
  clearActiveHostRuntimeState,
  getLinkedHosts,
  getProfileKey,
  resolveHostTargetIp,
  selectLinkedHost,
  syncCloudLinkedHosts,
  waitForLinkedHostTokens,
} from "../../lib/linkedHosts";
import BrandMark from "../brand/BrandMark";
import ProviderIcon from "./ProviderIcon";
import "../../styles/host-menu.css";

/**
 * Modal de conta e conexão automática com o PC Host.
 * - Login com Google ou Steam (Supabase Auth)
 * - Lista de PCs vinculados pelo hostname (estilo RemotePC)
 * - Vínculo de novo PC por código de 6 dígitos
 * - Fallback de descoberta automática na rede local (LAN)
 */
export default function AuthModal({ open, reason = "", canDismiss = false, onClose, onSwitchHost, onAuthenticated }) {
  const [session, setSession] = useState(null);
  const [linkedHosts, setLinkedHosts] = useState([]);
  const [loadingCloud, setLoadingCloud] = useState(false);

  const [pairingCode, setPairingCode] = useState("");
  const [claiming, setClaiming] = useState(false);

  const [scanning, setScanning] = useState(false);
  const [scanPercent, setScanPercent] = useState(0);
  const [discoveredServers, setDiscoveredServers] = useState([]);
  const [statusMessage, setStatusMessage] = useState("");
  const scanAbortRef = useRef(null);
  const isScanningRef = useRef(false);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const onAuthenticatedRef = useRef(onAuthenticated);
  onAuthenticatedRef.current = onAuthenticated;

  useEscapeKey(Boolean(open && canDismiss && onClose), () => {
    onClose?.();
  });

  const connectToCloudHost = useCallback((host) => {
    const targetIp = resolveHostTargetIp(host);
    if (!targetIp) {
      setStatusMessage("Este PC ainda não reportou seu IP. Verifique se ele está ligado.");
      return;
    }
    if (!host.deviceToken) {
      setStatusMessage(
        `O PC "${host.hostname}" precisa ser pareado neste dispositivo. Abra "Vincular Celular" no SyncRemote PC do computador e digite o código de 6 dígitos abaixo.`
      );
      return;
    }
    haptic.confirm();
    const profileKey = getProfileKey(sessionRef.current);
    const selected = selectLinkedHost(profileKey, {
      ...host,
      source: host.source || "cloud",
    });
    onAuthenticatedRef.current?.({ token: selected?.deviceToken || "" });
  }, []);

  const connectToLanServer = useCallback((srv, { silent = false } = {}) => {
    if (!srv?.ip) return;
    if (srv.requiresAuth && !srv.localToken) {
      setStatusMessage(
        `O PC "${srv.hostname || srv.ip}" exige autenticação. Abra "Vincular Celular" no SyncRemote PC do computador e informe o código de 6 dígitos acima.`
      );
      return;
    }
    if (!silent) {
      haptic.confirm();
    }
    const profileKey = getProfileKey(sessionRef.current);
    selectLinkedHost(profileKey, {
      hostname: srv.hostname || srv.ip,
      lanIp: srv.ip,
      port: String(srv.port || DEFAULT_API_PORT),
      protocol: srv.protocol || "http:",
      macAddress: srv.wol?.mac || "",
      broadcastIp: srv.wol?.broadcastIp || "",
      wolPort: srv.wol?.port || 9,
      appVersion: srv.version || "",
      lastStatus: "online",
      lastSeenAt: new Date().toISOString(),
      source: "lan",
    });
    onAuthenticatedRef.current?.({ token: srv.localToken || "" });
  }, []);

  const refreshCloudState = useCallback(async () => {
    if (!isCloudAuthConfigured) return null;
    setLoadingCloud(true);
    try {
      const currentSession = await getCloudSession();
      // Garante que os tokens por PC já saíram do Keystore antes de decidir reconectar
      await waitForLinkedHostTokens();
      setSession(currentSession);
      const profileKey = getProfileKey(currentSession);
      if (currentSession) {
        try {
          const hosts = await listLinkedHosts();
          const merged = syncCloudLinkedHosts(profileKey, hosts, isHostOnlineRecently);
          setLinkedHosts(merged);
          return { session: currentSession, hosts: merged };
        } catch (err) {
          // Mantém os PCs já salvos no perfil mesmo se a consulta na nuvem falhar
          const cached = getLinkedHosts(profileKey);
          setLinkedHosts(cached);
          throw err;
        }
      }
      setLinkedHosts(getLinkedHosts("local"));
      return { session: null, hosts: getLinkedHosts("local") };
    } catch (err) {
      const msg = String(err?.message || "");
      if (msg.toLowerCase().includes("failed to fetch")) {
        setStatusMessage("Não foi possível consultar seus PCs na Cloud agora. Você pode usar 'Detectar PC na Rede Local'.");
      } else {
        setStatusMessage(msg || "Erro ao consultar PCs vinculados.");
      }
      return null;
    } finally {
      setLoadingCloud(false);
    }
  }, []);

  const handleDiscoverServers = useCallback(async () => {
    if (isScanningRef.current) return;
    isScanningRef.current = true;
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
        // A descoberta usa a porta HTTP; com HTTPS fixado a porta ativa é a do certificado
        port: cfg.protocol === "https:" ? DEFAULT_API_PORT : cfg.port || DEFAULT_API_PORT,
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
      if (
        results.length === 1 &&
        !isCloudAuthConfigured &&
        (!results[0].requiresAuth || Boolean(results[0].localToken))
      ) {
        connectToLanServer(results[0], { silent: true });
      } else if (results.length === 0 && !sessionRef.current) {
        setStatusMessage(
          "Nenhum servidor encontrado na rede local. Verifique se o PC está ligado no mesmo Wi-Fi."
        );
      }
    } finally {
      if (scanAbortRef.current === controller) {
        scanAbortRef.current = null;
      }
      isScanningRef.current = false;
      setScanning(false);
    }
  }, [connectToLanServer]);

  useEffect(() => {
    if (!open) {
      scanAbortRef.current?.abort();
      return;
    }

    const isAuthRejection =
      reason === "http_401" ||
      reason === "axios_401" ||
      reason === "ws_401" ||
      reason === "missing_token";

    if (isAuthRejection) {
      setStatusMessage(
        "Autorização necessária neste PC. Abra \"Vincular Celular\" no SyncRemote PC do computador e digite o código de 6 dígitos."
      );
    }

    let cancelled = false;
    (async () => {
      if (isCloudAuthConfigured) {
        const cloud = await refreshCloudState();
        if (cancelled) return;
        // Só reconecta automaticamente se não foi aberto por erro 401/token ausente E o host já possui deviceToken salvo
        const single = cloud?.hosts?.length === 1 ? cloud.hosts[0] : null;
        if (
          !isAuthRejection &&
          single &&
          single.deviceToken &&
          isHostOnlineRecently(single.lastSeenAt || single.last_seen_at)
        ) {
          connectToCloudHost(single);
          return;
        }
      } else {
        handleDiscoverServers();
      }
    })();

    return () => {
      cancelled = true;
      scanAbortRef.current?.abort();
    };
  }, [open, reason, refreshCloudState, connectToCloudHost, handleDiscoverServers]);

  async function handleClaimCode(e) {
    e.preventDefault();
    if (claiming) return;
    setClaiming(true);
    setStatusMessage("");
    try {
      const claimed = await claimPairingCode(pairingCode);
      setPairingCode("");
      const profileKey = getProfileKey(sessionRef.current);
      if (claimed?.host_id) {
        const selected = selectLinkedHost(profileKey, {
          id: claimed.host_id,
          hostname: claimed.hostname,
          lanIp: claimed.lan_ip,
          tailscaleIp: claimed.tailscale_ip,
          port: String(claimed.port || DEFAULT_API_PORT),
          tlsPort: claimed.tls_port ?? "",
          tlsSpki: claimed.tls_spki_sha256 ?? "",
          macAddress: claimed.mac_address,
          broadcastIp: claimed.broadcast_ip,
          deviceToken: claimed.device_token || "",
          lastStatus: "online",
          lastSeenAt: new Date().toISOString(),
          source: "cloud",
        });
        onAuthenticatedRef.current?.({ token: selected?.deviceToken || "" });
        return;
      }
      const cloud = await refreshCloudState();
      if (cloud?.hosts?.length > 0 && cloud.hosts[0].deviceToken) {
        connectToCloudHost(cloud.hosts[0]);
      }
    } catch (err) {
      haptic.warn();
      setStatusMessage(err?.message || "Código inválido ou expirado.");
    } finally {
      setClaiming(false);
    }
  }

  async function handleGoogleLogin() {
    setStatusMessage("");
    try {
      await signInWithGoogle();
    } catch (err) {
      setStatusMessage(err?.message || "Falha ao iniciar login com Google.");
    }
  }

  function handleSteamLogin() {
    setStatusMessage("");
    try {
      signInWithSteam();
    } catch (err) {
      setStatusMessage(err?.message || "Falha ao iniciar login com Steam.");
    }
  }

  async function handleLogout() {
    haptic.tap();
    await signOutCloud();
    resetWebSocketSession();
    clearActiveHostRuntimeState();
    setSession(null);
    setLinkedHosts([]);
  }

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
          <BrandMark size={28} />
        </div>

        <h2 id="auth-modal-title" className="auth-modal-title">
          {session ? "Seus PCs Vinculados" : "Conectar ao SyncRemote PC"}
        </h2>

        <p className="auth-modal-desc">
          {session
            ? "Escolha seu PC pelo nome ou vincule um novo computador usando o código de 6 dígitos."
            : isCloudAuthConfigured
              ? "Entre com Google ou Steam para sincronizar seus PCs automaticamente, ou detecte na rede local."
              : "Detectando automaticamente seu PC Host na rede local."}
        </p>

        <div className="auth-modal-form">
          {isCloudAuthConfigured && !session && (
            <div className="auth-field-block" style={{ gap: "0.5rem" }}>
              <button
                type="button"
                className="btn btn-primary btn-block"
                onClick={handleGoogleLogin}
                disabled={loadingCloud}
              >
                <ProviderIcon provider="google" size={16} />
                <span>Entrar com Google</span>
              </button>

              <button
                type="button"
                className="btn btn-secondary btn-block"
                onClick={handleSteamLogin}
                disabled={loadingCloud}
              >
                <ProviderIcon provider="steam" size={16} />
                <span>Entrar com Steam</span>
              </button>
            </div>
          )}

          {session && (
            <>
              {linkedHosts.length > 0 && (
                <div className="auth-field-block" style={{ gap: "0.45rem" }}>
                  {linkedHosts.map((host) => {
                    const online =
                      host.lastStatus === "online" ||
                      isHostOnlineRecently(host.lastSeenAt || host.last_seen_at);
                    return (
                      <button
                        key={host.id}
                        type="button"
                        className="btn btn-primary btn-block"
                        style={{ justifyContent: "space-between", textAlign: "left" }}
                        onClick={() => connectToCloudHost(host)}
                      >
                        <span style={{ display: "inline-flex", alignItems: "center", gap: "0.45rem" }}>
                          <Server size={15} />
                          <strong>{host.hostname}</strong>
                        </span>
                        <span style={{ fontSize: "0.78rem", opacity: 0.9 }}>
                          {online ? "● Online" : "○ Offline"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              <form onSubmit={handleClaimCode} className="auth-field-block" style={{ gap: "0.45rem" }}>
                <label className="auth-field-label" htmlFor="pairing-code-input">
                  <KeyRound size={13} />
                  <span>Vincular novo PC (Código de 6 dígitos)</span>
                </label>
                <div className="pairing-code-row">
                  <input
                    id="pairing-code-input"
                    type="text"
                    inputMode="numeric"
                    maxLength={7}
                    className="field__input auth-input"
                    placeholder="Ex: 482-917"
                    value={pairingCode}
                    onChange={(e) => setPairingCode(e.target.value)}
                    autoComplete="off"
                  />
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={claiming || pairingCode.replace(/\D/g, "").length !== 6}
                  >
                    {claiming ? <Loader2 size={15} className="spin" /> : <Plus size={15} />}
                    <span>Vincular</span>
                  </button>
                </div>
              </form>

              <button
                type="button"
                className="btn btn-secondary btn-block"
                style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                onClick={handleLogout}
              >
                <LogOut size={14} style={{ flexShrink: 0 }} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                  Sair da conta ({session.user?.user_metadata?.name || session.user?.email?.split("@")[0] || "conectado"})
                </span>
              </button>
            </>
          )}

          {discoveredServers.length > 0 && (
            <div className="auth-field-block" style={{ gap: "0.45rem" }}>
              {discoveredServers.map((srv) => (
                <button
                  key={`${srv.ip}:${srv.port}`}
                  type="button"
                  className="btn btn-input-soft btn-block"
                  style={{ justifyContent: "space-between", textAlign: "left" }}
                  onClick={() => connectToLanServer(srv)}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "0.45rem" }}>
                    <Server size={15} />
                    <strong>{srv.hostname}</strong>
                  </span>
                  <span style={{ fontSize: "0.78rem", opacity: 0.85 }}>
                    LAN • {srv.ip}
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
                <span>Procurando PC na rede local... {scanPercent}%</span>
              </>
            ) : (
              <>
                <Radar size={16} />
                <span>Detectar PC na Rede Local</span>
              </>
            )}
          </button>

          {onSwitchHost && (
            <button
              type="button"
              className="btn btn-secondary btn-block"
              onClick={onSwitchHost}
            >
              <span>Voltar para escolha de máquinas</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
