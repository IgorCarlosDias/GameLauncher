import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  KeyRound,
  Loader2,
  LogOut,
  Menu,
  Monitor,
  Plus,
  Radar,
  RefreshCw,
  Server,
  Wifi,
} from "lucide-react";
import { DEFAULT_API_PORT, getServerConfig, setApiToken, setServerConfig } from "../../api";
import { discoverLocalServers } from "../../lib/discovery";
import { haptic } from "../../lib/haptics";
import {
  claimPairingCode,
  isCloudAuthConfigured,
  isHostOnlineRecently,
  listLinkedHosts,
} from "../../lib/supabaseCloud";
import { syncLearnedWolConfig } from "../../lib/wol";
import "../../styles/host-menu.css";

export default function HostSelectorScreen({
  session,
  onSelectHost,
  onOpenMenu,
  onLogout,
}) {
  const [linkedHosts, setLinkedHosts] = useState([]);
  const [lanHosts, setLanHosts] = useState([]);
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [scanningLan, setScanningLan] = useState(false);

  const [pairingCode, setPairingCode] = useState("");
  const [claiming, setClaiming] = useState(false);
  const [message, setMessage] = useState("");
  const scanAbortRef = useRef(null);

  const loadCloudHosts = useCallback(async () => {
    if (!isCloudAuthConfigured || !session) return;
    setLoadingCloud(true);
    try {
      const hosts = await listLinkedHosts();
      setLinkedHosts(hosts);
    } catch {
      // Silencioso: usuário ainda pode usar LAN
    } finally {
      setLoadingCloud(false);
    }
  }, [session]);

  const scanLanHosts = useCallback(async () => {
    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;
    setScanningLan(true);
    setMessage("");
    try {
      const cfg = getServerConfig();
      const found = await discoverLocalServers({
        preferredHost: cfg.host || "",
        port: cfg.port || DEFAULT_API_PORT,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setLanHosts(found);
      }
    } finally {
      if (scanAbortRef.current === controller) {
        scanAbortRef.current = null;
      }
      setScanningLan(false);
    }
  }, []);

  useEffect(() => {
    loadCloudHosts();
    scanLanHosts();
    return () => {
      scanAbortRef.current?.abort();
    };
  }, [loadCloudHosts, scanLanHosts]);

  function handlePickCloudHost(host) {
    const targetIp = host?.lan_ip || host?.tailscale_ip;
    if (!targetIp) {
      setMessage("Este PC ainda não reportou seu IP. Ligue o PC e atualize a lista.");
      return;
    }
    haptic.confirm();
    setServerConfig({
      protocol: "http:",
      host: targetIp,
      port: String(host.port || DEFAULT_API_PORT),
    });
    if (host.local_secret) {
      setApiToken(host.local_secret, { remember: true });
    }
    if (host.mac_address) {
      syncLearnedWolConfig({
        mac: host.mac_address,
        broadcastIp: host.broadcast_ip || "",
        port: 9,
      });
    }
    onSelectHost?.({ hostname: host.hostname, ip: targetIp });
  }

  function handlePickLanHost(srv) {
    if (!srv?.ip) return;
    haptic.confirm();
    setServerConfig({
      protocol: srv.protocol || "http:",
      host: srv.ip,
      port: String(srv.port || DEFAULT_API_PORT),
    });
    if (srv.localToken) {
      setApiToken(srv.localToken, { remember: true });
    }
    if (srv.wol?.mac) {
      syncLearnedWolConfig(srv.wol);
    }
    onSelectHost?.({ hostname: srv.hostname, ip: srv.ip });
  }

  async function handleClaim(e) {
    e.preventDefault();
    if (claiming) return;
    setClaiming(true);
    setMessage("");
    try {
      await claimPairingCode(pairingCode);
      setPairingCode("");
      await loadCloudHosts();
    } catch (err) {
      haptic.warn();
      setMessage(err?.message || "Código inválido ou expirado.");
    } finally {
      setClaiming(false);
    }
  }

  const userName =
    session?.user?.user_metadata?.full_name ||
    session?.user?.user_metadata?.name ||
    session?.user?.email?.split("@")[0] ||
    "Modo Local";

  return (
    <div className="host-selector-screen">
      <header className="host-selector-header">
        <button
          type="button"
          className="host-icon-btn"
          onClick={() => {
            haptic.tap();
            onOpenMenu?.();
          }}
          aria-label="Abrir menu lateral"
        >
          <Menu size={20} />
        </button>

        <div className="host-selector-header__center">
          <span className="host-selector-header__brand">GAMELAUNCHER</span>
          <span className="host-selector-header__user">{userName}</span>
        </div>

        <button
          type="button"
          className="host-icon-btn host-icon-btn--danger"
          onClick={() => {
            haptic.tap();
            onLogout?.();
          }}
          aria-label="Sair da conta"
          title="Sair da conta"
        >
          <LogOut size={18} />
        </button>
      </header>

      <main className="host-selector-body">
        <div className="host-selector-intro">
          <h1>Escolha sua máquina</h1>
          <p>Selecione qual computador deseja controlar e jogar agora.</p>
        </div>

        {/* Lista de PCs vinculados na nuvem */}
        {session && (
          <section className="host-section">
            <div className="host-section__head">
              <span>PCs Vinculados</span>
              <button
                type="button"
                className="host-refresh-btn"
                onClick={loadCloudHosts}
                disabled={loadingCloud}
              >
                <RefreshCw size={14} className={loadingCloud ? "spin" : ""} />
                <span>Atualizar</span>
              </button>
            </div>

            {linkedHosts.length > 0 ? (
              <div className="host-cards">
                {linkedHosts.map((host) => {
                  const online = isHostOnlineRecently(host.last_seen_at);
                  return (
                    <button
                      key={host.id}
                      type="button"
                      className={`host-card${online ? " is-online" : ""}`}
                      onClick={() => handlePickCloudHost(host)}
                    >
                      <div className="host-card__icon">
                        <Monitor size={22} />
                      </div>
                      <div className="host-card__info">
                        <strong>{host.hostname}</strong>
                        <span>{host.lan_ip || host.tailscale_ip || "Sem IP"}</span>
                      </div>
                      <span className={`host-badge${online ? " is-online" : ""}`}>
                        {online ? "Online" : "Offline"}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="host-empty">
                {loadingCloud
                  ? "Carregando seus computadores..."
                  : "Nenhum PC vinculado ainda. Use o código de 6 dígitos abaixo ou detecte na rede local."}
              </p>
            )}

            <form className="host-pairing-form" onSubmit={handleClaim}>
              <label htmlFor="host-pair-code">
                <KeyRound size={13} />
                <span>Vincular novo PC (Código de 6 dígitos)</span>
              </label>
              <div className="host-pairing-row">
                <input
                  id="host-pair-code"
                  type="text"
                  inputMode="numeric"
                  maxLength={7}
                  placeholder="Ex: 482-917"
                  value={pairingCode}
                  onChange={(e) => setPairingCode(e.target.value)}
                />
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={claiming || pairingCode.replace(/\D/g, "").length !== 6}
                >
                  {claiming ? <Loader2 size={14} className="spin" /> : <Plus size={14} />}
                  <span>Vincular</span>
                </button>
              </div>
            </form>
          </section>
        )}

        {/* Lista de PCs encontrados na Rede Local (LAN) */}
        <section className="host-section">
          <div className="host-section__head">
            <span>Rede Local (Wi-Fi / LAN)</span>
            <button
              type="button"
              className="host-refresh-btn"
              onClick={scanLanHosts}
              disabled={scanningLan}
            >
              {scanningLan ? <Loader2 size={14} className="spin" /> : <Radar size={14} />}
              <span>{scanningLan ? "Buscando..." : "Buscar"}</span>
            </button>
          </div>

          {lanHosts.length > 0 ? (
            <div className="host-cards">
              {lanHosts.map((srv) => (
                <button
                  key={`${srv.ip}:${srv.port}`}
                  type="button"
                  className="host-card is-online"
                  onClick={() => handlePickLanHost(srv)}
                >
                  <div className="host-card__icon">
                    <Server size={22} />
                  </div>
                  <div className="host-card__info">
                    <strong>{srv.hostname}</strong>
                    <span>{srv.ip}</span>
                  </div>
                  <span className="host-badge is-online">
                    <Wifi size={12} /> LAN
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="host-empty">
              {scanningLan
                ? "Procurando computadores na rede local..."
                : "Nenhum computador encontrado na rede local."}
            </p>
          )}
        </section>

        {message && (
          <div className="login-error" role="alert">
            {message}
          </div>
        )}
      </main>
    </div>
  );
}
