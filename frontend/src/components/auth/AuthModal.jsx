import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Radar,
  Radio,
  RotateCcw,
  Server,
  ShieldCheck,
  Sparkles,
  Wifi,
  X,
} from "lucide-react";
import {
  DEFAULT_API_PORT,
  ENV_DEFAULT_HOST,
  ENV_DEFAULT_TOKEN,
  apiFetch,
  clearServerConfig,
  getApiToken,
  getServerConfig,
  isNativeApp,
  parseServerInput,
  setApiToken,
  setServerConfig,
} from "../../api";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { discoverLocalServers } from "../../lib/discovery";
import { haptic } from "../../lib/haptics";
import {
  formatMacInput,
  getWolConfig,
  normalizeMac,
  setWolConfig,
  syncLearnedWolConfig,
} from "../../lib/wol";

function formatServerField(cfg) {
  if (!cfg?.host) return ENV_DEFAULT_HOST || "";
  if (cfg.protocol === "https:") {
    return `https://${cfg.host}${cfg.port ? `:${cfg.port}` : ""}`;
  }
  if (cfg.port && String(cfg.port) !== String(DEFAULT_API_PORT)) {
    return `${cfg.host}:${cfg.port}`;
  }
  return cfg.host;
}

/**
 * Modal de pareamento e conexão segura com o PC Host.
 * Permite configurar tanto o endereço IP/Tailscale do computador (obrigatório no APK Android)
 * quanto o Bearer Token (`gamelauncher_auth_token`).
 */
export default function AuthModal({ open, reason, canDismiss = false, onClose, onAuthenticated }) {
  const native = isNativeApp();

  const [hostInput, setHostInput] = useState(() => formatServerField(getServerConfig()));
  const [editingHost, setEditingHost] = useState(() => {
    const cfg = getServerConfig();
    return (
      native ||
      reason === "connection" ||
      reason === "wol_mac" ||
      cfg.isCustom ||
      !cfg.host
    );
  });
  const [macInput, setMacInput] = useState(() => getWolConfig().mac || "");
  const [tokenInput, setTokenInput] = useState(() => getApiToken() || "");
  const [remember, setRemember] = useState(true);
  const [showSecret, setShowSecret] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanPercent, setScanPercent] = useState(0);
  const [discoveredServers, setDiscoveredServers] = useState([]);
  const scanAbortRef = useRef(null);

  const handleDiscoverServers = useCallback(async () => {
    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;

    setScanning(true);
    setScanPercent(0);
    setError("");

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
      setDiscoveredServers(results);
      if (results.length === 1) {
        const srv = results[0];
        const formatted =
          srv.port && String(srv.port) !== String(DEFAULT_API_PORT)
            ? `${srv.ip}:${srv.port}`
            : srv.ip;
        setHostInput(formatted);
        if (srv.wol?.mac) {
          setMacInput(srv.wol.mac);
          syncLearnedWolConfig(srv.wol);
        }
      }
    } finally {
      if (scanAbortRef.current === controller) {
        scanAbortRef.current = null;
      }
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      scanAbortRef.current?.abort();
      return;
    }
    const cfg = getServerConfig();
    if ((native || reason === "connection") && !cfg.host) {
      handleDiscoverServers();
    }
    return () => {
      scanAbortRef.current?.abort();
    };
  }, [open, native, reason, handleDiscoverServers]);

  function handleSelectDiscovered(srv) {
    haptic.select();
    const formatted =
      srv.port && String(srv.port) !== String(DEFAULT_API_PORT)
        ? `${srv.ip}:${srv.port}`
        : srv.ip;
    setHostInput(formatted);
    if (srv.wol?.mac) {
      setMacInput(srv.wol.mac);
      syncLearnedWolConfig(srv.wol);
    }
    setError("");
    if (!srv.requiresAuth) {
      setServerConfig({ protocol: srv.protocol || "http:", host: srv.ip, port: srv.port });
      onAuthenticated?.({ token: "" });
    }
  }

  useEscapeKey(Boolean(open && canDismiss && onClose), () => {
    onClose?.();
  });

  if (!open) return null;

  const currentCfg = getServerConfig();
  const savedWol = getWolConfig();
  const isWolReason = reason === "wol_mac";
  const isConnectionMode = reason === "connection" || isWolReason || native || editingHost;

  async function handleSubmit(e) {
    if (e) e.preventDefault();

    let targetBaseUrl = currentCfg.apiBase;
    let parsedServer = null;

    if (editingHost || native || !currentCfg.configured) {
      parsedServer = parseServerInput(hostInput, DEFAULT_API_PORT);
      if (!parsedServer || !parsedServer.host) {
        setError("Informe o endereço IP ou domínio Tailscale do PC (ex: 192.168.0.204).");
        haptic.warn();
        return;
      }
      if (
        native &&
        (parsedServer.host === "localhost" ||
          parsedServer.host === "127.0.0.1" ||
          parsedServer.host === "::1")
      ) {
        setError("No aplicativo Android, informe o IP da rede local ou Tailscale do seu PC (não localhost).");
        haptic.warn();
        return;
      }
      const authority = parsedServer.port
        ? `${parsedServer.host}:${parsedServer.port}`
        : parsedServer.host;
      targetBaseUrl = `${parsedServer.protocol}//${authority}`;
    }

    const trimmedMac = macInput.trim();
    const normalizedMac = trimmedMac ? normalizeMac(trimmedMac) : "";
    if (trimmedMac && !normalizedMac) {
      setError("Endereço MAC inválido. Use 12 caracteres hexadecimais (ex: D8:BB:C1:12:34:56).");
      haptic.warn();
      return;
    }
    if (isWolReason && !normalizedMac) {
      setError("Informe o endereço MAC físico da placa de rede do PC para acordá-lo desligado.");
      haptic.warn();
      return;
    }

    const cleanedToken = tokenInput.trim();
    if (!cleanedToken) {
      setError("Informe a chave de acesso (API_TOKEN) configurada no PC.");
      haptic.warn();
      return;
    }

    setVerifying(true);
    setError("");

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5500);

    try {
      const response = await apiFetch("/auth/verify", {
        method: "GET",
        baseUrl: targetBaseUrl,
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${cleanedToken}`,
          "x-api-token": cleanedToken,
        },
        skipAuthPrompt: true,
      });

      if (response.status === 401 || response.status === 403) {
        setError("Chave de acesso inválida ou recusada pelo host.");
        haptic.warn();
        return;
      }

      if (!response.ok) {
        setError("Não foi possível validar a conexão. Verifique a porta da API no PC.");
        haptic.warn();
        return;
      }

      const verifyData = await response.json().catch(() => null);

      if (parsedServer) {
        setServerConfig(parsedServer);
      }
      setApiToken(cleanedToken, { remember });

      if (normalizedMac && (normalizedMac !== savedWol.mac || isWolReason)) {
        setWolConfig({
          mac: normalizedMac,
          broadcastIp: verifyData?.wol?.broadcastIp || savedWol.broadcastIp || "",
          source: "manual",
        });
      } else if (!normalizedMac && savedWol.source === "manual") {
        setWolConfig({ mac: "" });
        if (verifyData?.wol?.mac) {
          syncLearnedWolConfig(verifyData.wol);
        }
      } else if (verifyData?.wol?.mac) {
        syncLearnedWolConfig(verifyData.wol);
      }

      haptic.success();
      onAuthenticated?.({ token: cleanedToken, offlineSaved: false });
    } catch {
      // Se o PC estiver desligado/iniciando (ex: para Wake-on-LAN), salva localmente para reconectar assim que responder
      if (parsedServer) {
        setServerConfig(parsedServer);
      }
      setApiToken(cleanedToken, { remember });
      if (normalizedMac) {
        setWolConfig({
          mac: normalizedMac,
          broadcastIp: savedWol.broadcastIp || "",
          source: "manual",
        });
      }
      haptic.confirm();
      onAuthenticated?.({ token: cleanedToken, offlineSaved: true });
    } finally {
      clearTimeout(timeoutId);
      setVerifying(false);
    }
  }

  function handleUseEnvToken() {
    if (!ENV_DEFAULT_TOKEN) return;
    haptic.tap();
    setTokenInput(ENV_DEFAULT_TOKEN);
    setError("");
  }

  function handleResetHost() {
    haptic.tap();
    const next = clearServerConfig();
    setHostInput(formatServerField(next));
    if (!native) {
      setEditingHost(false);
    }
    setError("");
  }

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
          {isWolReason ? (
            <Radio size={24} />
          ) : isConnectionMode ? (
            <Wifi size={24} />
          ) : (
            <KeyRound size={24} />
          )}
        </div>

        <h2 id="auth-modal-title" className="auth-modal-title">
          {isWolReason
            ? "Wake-on-LAN (Ligar PC)"
            : isConnectionMode
              ? "Conectar ao PC Host"
              : "Chave de Acesso do Host"}
        </h2>

        <p className="auth-modal-desc">
          {reason === "http_401" || reason === "axios_401"
            ? "Sessão não autorizada (401). Confira o IP do computador e o Bearer Token configurado no servidor."
            : isWolReason
              ? "O PC está desligado e este aparelho ainda não memorizou o endereço MAC dele. Informe o MAC físico da placa de rede (ou conecte uma vez com o PC ligado)."
              : isConnectionMode
                ? "Informe o IP da rede local (Wi-Fi) ou Tailscale do seu computador e o API_TOKEN do GameLauncher."
                : "Para proteger seu computador na rede local, insira o API_TOKEN definido nas configurações do servidor."}
        </p>

        <form onSubmit={handleSubmit} className="auth-modal-form">
          {editingHost ? (
            <>
              <div className="auth-field-block">
                <button
                  type="button"
                  className="btn btn-secondary btn-block"
                  onClick={handleDiscoverServers}
                  disabled={scanning || verifying}
                >
                  {scanning ? (
                    <>
                      <Loader2 size={15} className="spin" />
                      <span>Procurando PC na rede... {scanPercent}%</span>
                    </>
                  ) : (
                    <>
                      <Radar size={15} />
                      <span>Detectar Servidor Automaticamente</span>
                    </>
                  )}
                </button>

                {discoveredServers.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem", marginTop: "0.5rem" }}>
                    {discoveredServers.map((srv) => (
                      <button
                        key={`${srv.ip}:${srv.port}`}
                        type="button"
                        className="btn btn-input-soft btn-block"
                        style={{ justifyContent: "space-between", textAlign: "left" }}
                        onClick={() => handleSelectDiscovered(srv)}
                      >
                        <span>
                          <strong>{srv.hostname}</strong> ({srv.ip})
                        </span>
                        <span style={{ fontSize: "0.75rem", opacity: 0.8 }}>
                          {srv.wol?.mac ? "MAC sincronizado" : `v${srv.version || "?"}`}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="auth-field-block">
                <label className="auth-field-label" htmlFor="auth-host-input">
                  <Server size={13} />
                  <span>Endereço IP do PC (porta padrão {DEFAULT_API_PORT})</span>
                </label>
                <div className="auth-input-group">
                  <input
                    id="auth-host-input"
                    type="text"
                    inputMode="url"
                    className="field__input auth-input auth-input--host"
                    placeholder={`Ex: 192.168.0.204 ou 100.80.1.2:${DEFAULT_API_PORT}`}
                    value={hostInput}
                    onChange={(e) => {
                      setHostInput(e.target.value);
                      if (error) setError("");
                    }}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                  />
                </div>
                {!native && currentCfg.isCustom && (
                  <button
                    type="button"
                    className="auth-host-reset-btn"
                    onClick={handleResetHost}
                  >
                    <RotateCcw size={12} />
                    <span>Usar endereço automático do navegador</span>
                  </button>
                )}
              </div>

              <div className="auth-field-block">
                <label className="auth-field-label" htmlFor="auth-mac-input">
                  <Radio size={13} />
                  <span>
                    MAC da Placa de Rede — Wake-on-LAN{" "}
                    {isWolReason ? "(obrigatório)" : "(opcional / automático)"}
                  </span>
                </label>
                <div className="auth-input-group">
                  <input
                    id="auth-mac-input"
                    type="text"
                    className="field__input auth-input auth-input--host"
                    placeholder="Automático ao conectar (ex: D8:BB:C1:12:34:56)"
                    value={macInput}
                    onChange={(e) => {
                      setMacInput(formatMacInput(e.target.value));
                      if (error) setError("");
                    }}
                    autoFocus={isWolReason}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                  />
                </div>
                {savedWol.mac && savedWol.source === "auto" && macInput === savedWol.mac && (
                  <span className="auth-field-hint">
                    ✓ MAC memorizado automaticamente do PC Host ({savedWol.mac})
                  </span>
                )}
              </div>
            </>
          ) : (
            <div className="auth-host-summary">
              <span className="auth-host-summary__info">
                <Server size={13} />
                <span>
                  Host: <strong>{currentCfg.host || "automático"}</strong>
                </span>
              </span>
              <button
                type="button"
                className="auth-host-edit-btn"
                onClick={() => {
                  haptic.tap();
                  setEditingHost(true);
                }}
              >
                Alterar IP
              </button>
            </div>
          )}

          <div className="auth-field-block">
            <label className="auth-field-label" htmlFor="auth-token-input">
              <KeyRound size={13} />
              <span>Chave de Acesso (API_TOKEN)</span>
            </label>
            <div className="auth-input-group">
              <input
                id="auth-token-input"
                type={showSecret ? "text" : "password"}
                className="field__input auth-input"
                placeholder="Ex: gl_sec_..."
                value={tokenInput}
                onChange={(e) => {
                  setTokenInput(e.target.value);
                  if (error) setError("");
                }}
                autoFocus={!isWolReason && (!editingHost || Boolean(hostInput))}
                autoComplete="off"
                spellCheck={false}
              />
              <button
                type="button"
                className="icon-btn auth-eye-btn"
                onClick={() => setShowSecret((prev) => !prev)}
                aria-label={showSecret ? "Ocultar chave" : "Mostrar chave"}
              >
                {showSecret ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>

          {ENV_DEFAULT_TOKEN && tokenInput !== ENV_DEFAULT_TOKEN && (
            <button
              type="button"
              className="auth-env-hint-btn"
              onClick={handleUseEnvToken}
            >
              <Sparkles size={14} />
              <span>Usar chave detectada no ambiente local</span>
            </button>
          )}

          <label className="auth-remember-row">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />
            <span>Lembrar neste aparelho</span>
          </label>

          {error && (
            <p className="auth-error-msg" role="alert">
              {error}
            </p>
          )}

          <button
            type="submit"
            className="btn btn-primary btn-block auth-submit-btn"
            disabled={verifying}
          >
            {verifying ? (
              <>
                <Loader2 size={18} className="spin" />
                <span>Conectando ao host…</span>
              </>
            ) : (
              <>
                <ShieldCheck size={18} />
                <span>{isConnectionMode ? "Salvar e Conectar" : "Autenticar Dispositivo"}</span>
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
