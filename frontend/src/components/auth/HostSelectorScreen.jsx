import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  CheckCircle2,
  CircleHelp,
  KeyRound,
  Loader2,
  LogOut,
  Menu,
  Monitor,
  Plus,
  Power,
  Radar,
  Radio,
  RefreshCw,
  Server,
  Trash2,
  Wifi,
  WifiOff,
} from "lucide-react";
import { DEFAULT_API_PORT, getServerConfig } from "../../api";
import { discoverLocalServers } from "../../lib/discovery";
import { haptic } from "../../lib/haptics";
import {
  getLinkedHosts,
  getProfileKey,
  hydrateLinkedHosts,
  removeLinkedHost,
  resolveHostTargetIp,
  selectLinkedHost,
  syncCloudLinkedHosts,
  syncLanDiscoveryHosts,
  updateLinkedHostStatus,
  upsertLinkedHost,
} from "../../lib/linkedHosts";
import {
  claimPairingCode,
  isCloudAuthConfigured,
  isHostOnlineRecently,
  listLinkedHosts,
} from "../../lib/supabaseCloud";
import { triggerWakeOnLan } from "../../lib/wol";
import {
  hasSeenPairingGuide,
  markPairingGuideSeen,
  shouldAutoOpenPairingGuide,
} from "../../lib/pairingGuide";
import "../../styles/host-menu.css";
import BrandMark from "../brand/BrandMark";
import PairingGuide from "./PairingGuide";

const HOST_PROBE_TIMEOUT_MS = 1800;
const WOL_POLL_INTERVAL_MS = 2500;
const WOL_WAIT_TIMEOUT_MS = 90_000;
const CODE_HIGHLIGHT_MS = 1600;

async function probeSingleHost(host) {
  const rawCandidates = [host.tailscaleIp, host.lanIp].filter(Boolean);
  const port = String(host.port || DEFAULT_API_PORT);
  const explicitHttps = host.protocol === "https:";

  // Prefere HTTPS/WSS automaticamente quando o host usa *.ts.net ou protocolo https:
  const probes = [];
  for (const addr of rawCandidates) {
    const isTsDns = /\.ts\.net$/i.test(addr);
    if (explicitHttps || isTsDns) {
      probes.push({ ip: addr, protocol: "https:", port: isTsDns ? "" : port });
    }
  }
  for (const addr of [host.lanIp, host.tailscaleIp].filter(Boolean)) {
    if (!/\.ts\.net$/i.test(addr)) {
      probes.push({ ip: addr, protocol: "http:", port });
    }
  }

  let cleartextBlocked = false;
  for (const target of probes) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HOST_PROBE_TIMEOUT_MS);
    const authority = target.port ? `${target.ip}:${target.port}` : target.ip;
    try {
      const res = await fetch(`${target.protocol}//${authority}/discover`, {
        method: "GET",
        mode: "cors",
        cache: "no-store",
        signal: controller.signal,
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data && data.service === "gamelauncher") {
          return {
            online: true,
            ip: target.protocol === "https:" ? target.ip : (data.ip || target.ip),
            port: target.port || String(data.port || port),
            protocol: target.protocol,
            hostname: data.hostname || host.hostname,
            macAddress: data.wol?.mac || host.macAddress || "",
            broadcastIp: data.wol?.broadcastIp || host.broadcastIp || "",
            appVersion: data.version || host.appVersion || "",
          };
        }
      }
    } catch (err) {
      if (/cleartext/i.test(String(err?.message || ""))) {
        cleartextBlocked = true;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  return { online: false, cleartextBlocked };
}

export default function HostSelectorScreen({
  session,
  onSelectHost,
  onOpenMenu,
  onLogout,
}) {
  const profileKey = getProfileKey(session);

  const [linkedHosts, setLinkedHosts] = useState(() => getLinkedHosts(profileKey));
  const [lanHosts, setLanHosts] = useState([]);
  const [loadingHosts, setLoadingHosts] = useState(false);
  const [scanningLan, setScanningLan] = useState(false);

  const [pairingCode, setPairingCode] = useState("");
  const [claiming, setClaiming] = useState(false);
  const [message, setMessage] = useState("");
  const [feedbackTone, setFeedbackTone] = useState("error"); // "info" | "success" | "error"
  const [wakeStates, setWakeStates] = useState({}); // { [hostId]: { state, detail } }

  // Guia "Como vincular": "first-run" abre sozinho uma vez; "manual" vem do botão de ajuda
  const [guide, setGuide] = useState({ open: false, mode: "first-run" });
  const [codeGuided, setCodeGuided] = useState(false);
  const autoGuideCheckedRef = useRef(false);
  const lanFoundCountRef = useRef(0);
  const codeInputRef = useRef(null);
  const helpButtonRef = useRef(null);

  const scanAbortRef = useRef(null);
  const wakeTimersRef = useRef(new Map());

  const clearWakeTimer = useCallback((hostId) => {
    const entry = wakeTimersRef.current.get(hostId);
    if (entry) {
      clearInterval(entry.interval);
      clearTimeout(entry.timeout);
      wakeTimersRef.current.delete(hostId);
    }
  }, []);

  useEffect(() => {
    const timers = wakeTimersRef.current;
    return () => {
      scanAbortRef.current?.abort();
      for (const entry of timers.values()) {
        clearInterval(entry.interval);
        clearTimeout(entry.timeout);
      }
      timers.clear();
    };
  }, []);

  // Re-hidrata ao trocar de perfil/sessão sem nunca apagar PCs salvos
  useEffect(() => {
    let active = true;
    hydrateLinkedHosts(profileKey).then((hydrated) => {
      if (active) setLinkedHosts(hydrated);
    });
    return () => {
      active = false;
    };
  }, [profileKey]);

  const probeAllLinkedHosts = useCallback(
    async (hostsSnapshot) => {
      if (!hostsSnapshot || hostsSnapshot.length === 0) return;
      const results = await Promise.all(
        hostsSnapshot.map(async (host) => ({
          host,
          probe: await probeSingleHost(host),
        }))
      );

      let latest = getLinkedHosts(profileKey);
      let anyCleartextBlocked = false;
      for (const { host, probe } of results) {
        if (probe.cleartextBlocked) anyCleartextBlocked = true;
        if (probe.online) {
          latest = updateLinkedHostStatus(
            profileKey,
            { id: host.id },
            {
              lastStatus: "online",
              lastSeenAt: new Date().toISOString(),
              lanIp: probe.ip || host.lanIp,
              port: probe.port || host.port,
              protocol: probe.protocol || host.protocol || "http:",
              hostname: probe.hostname || host.hostname,
              macAddress: probe.macAddress || host.macAddress,
              broadcastIp: probe.broadcastIp || host.broadcastIp,
              appVersion: probe.appVersion || host.appVersion,
            }
          );
        } else {
          // Mantém online se heartbeat recente na nuvem; senão marca como offline sem remover
          const cloudRecent =
            host.source === "cloud" && isHostOnlineRecently(host.lastSeenAt);
          latest = updateLinkedHostStatus(
            profileKey,
            { id: host.id },
            { lastStatus: cloudRecent ? "online" : "offline" }
          );
        }
      }
      setLinkedHosts(latest);
      if (anyCleartextBlocked) {
        setFeedbackTone("error");
        setMessage(
          "Conexão HTTP bloqueada pela política de rede/cleartext do Android. Use o endereço HTTPS de acesso remoto do PC ou verifique o IP/TLS do host."
        );
      }
    },
    [profileKey]
  );

  const loadLinkedHosts = useCallback(async () => {
    setLoadingHosts(true);
    try {
      let current = await hydrateLinkedHosts(profileKey);
      setLinkedHosts(current);

      if (isCloudAuthConfigured && session) {
        try {
          const cloudHosts = await listLinkedHosts();
          current = syncCloudLinkedHosts(profileKey, cloudHosts, isHostOnlineRecently);
          setLinkedHosts(current);
        } catch {
          // Falha na nuvem não apaga os PCs persistidos no perfil
        }
      }

      await probeAllLinkedHosts(current);
    } finally {
      setLoadingHosts(false);
      // Primeiro acesso: decide uma única vez, depois que a lista de PCs (local + nuvem) carregou.
      // Quem já tem PC vinculado ou visível na rede local nunca vê o guia automaticamente.
      if (!autoGuideCheckedRef.current) {
        autoGuideCheckedRef.current = true;
        if (
          shouldAutoOpenPairingGuide({
            seen: hasSeenPairingGuide(),
            hasSession: Boolean(session),
            hostsLoaded: true,
            linkedHostCount: getLinkedHosts(profileKey).length,
            lanHostCount: lanFoundCountRef.current,
          })
        ) {
          setGuide({ open: true, mode: "first-run" });
        }
      }
    }
  }, [profileKey, session, probeAllLinkedHosts]);

  const scanLanHosts = useCallback(async () => {
    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;
    setScanningLan(true);
    try {
      const cfg = getServerConfig();
      const found = await discoverLocalServers({
        preferredHost: cfg.host || "",
        // A descoberta usa a porta HTTP; com HTTPS fixado a porta ativa é a do certificado
        port: cfg.protocol === "https:" ? DEFAULT_API_PORT : cfg.port || DEFAULT_API_PORT,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        lanFoundCountRef.current = found.length;
        setLanHosts(found);
        if (found.length > 0) {
          const updated = syncLanDiscoveryHosts(profileKey, found);
          setLinkedHosts(updated);
        }
      }
    } finally {
      if (scanAbortRef.current === controller) {
        scanAbortRef.current = null;
      }
      setScanningLan(false);
    }
  }, [profileKey]);

  useEffect(() => {
    loadLinkedHosts();
    scanLanHosts();
  }, [loadLinkedHosts, scanLanHosts]);

  useEffect(() => {
    if (!codeGuided) return undefined;
    const timer = setTimeout(() => setCodeGuided(false), CODE_HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [codeGuided]);

  const openGuide = useCallback(() => {
    haptic.tap();
    setGuide({ open: true, mode: "manual" });
  }, []);

  const handleGuideDismiss = useCallback(
    (reason) => {
      markPairingGuideSeen();
      const reopenedManually = guide.mode === "manual";
      if (reason === "finish") {
        // Foco ainda dentro do toque do usuário: o Android abre o teclado no campo do código
        codeInputRef.current?.focus({ preventScroll: true });
      }
      setGuide((g) => ({ ...g, open: false }));
      requestAnimationFrame(() => {
        if (reason === "finish") {
          codeInputRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
          codeInputRef.current?.focus({ preventScroll: true });
          setCodeGuided(true);
        } else if (reopenedManually) {
          helpButtonRef.current?.focus({ preventScroll: true });
        }
      });
    },
    [guide.mode]
  );

  function handlePickLinkedHost(host) {
    const targetIp = resolveHostTargetIp(host);
    if (!targetIp && !host.macAddress) {
      setFeedbackTone("error");
      setMessage("Este PC ainda não possui IP nem endereço MAC salvo.");
      return;
    }
    haptic.confirm();
    const selected = selectLinkedHost(profileKey, host);
    setLinkedHosts(getLinkedHosts(profileKey));
    onSelectHost?.({
      id: selected.id,
      hostname: selected.hostname,
      ip: targetIp,
      offline: selected.lastStatus !== "online",
    });
  }

  const handlePickLanHost = useCallback(
    (srv) => {
      if (!srv?.ip) return;
      haptic.confirm();
      const nowIso = new Date().toISOString();
      const selected = selectLinkedHost(profileKey, {
        hostname: srv.hostname || srv.ip,
        lanIp: srv.ip,
        port: String(srv.port || DEFAULT_API_PORT),
        protocol: srv.protocol || "http:",
        macAddress: srv.wol?.mac || "",
        broadcastIp: srv.wol?.broadcastIp || "",
        wolPort: srv.wol?.port || 9,
        appVersion: srv.version || "",
        lastStatus: "online",
        lastSeenAt: nowIso,
        source: "lan",
      });
      setLinkedHosts(getLinkedHosts(profileKey));
      onSelectHost?.({ id: selected.id, hostname: selected.hostname, ip: srv.ip });
    },
    [profileKey, onSelectHost]
  );

  async function handleWakeLinkedHost(e, host) {
    e.stopPropagation();
    const currentWake = wakeStates[host.id]?.state;
    if (currentWake === "sending" || currentWake === "waiting") return;

    if (!host.macAddress) {
      haptic.warn();
      setFeedbackTone("error");
      setMessage(
        `O PC "${host.hostname}" ainda não tem endereço MAC salvo. Conecte-se a ele ligado uma vez para salvar automaticamente.`
      );
      return;
    }

    clearWakeTimer(host.id);
    haptic.confirm();
    setMessage("");
    setWakeStates((prev) => ({
      ...prev,
      [host.id]: { state: "sending", detail: "Enviando pacote WoL..." },
    }));

    try {
      const targetIp = resolveHostTargetIp(host);
      const res = await triggerWakeOnLan({
        mac: host.macAddress,
        broadcastIp: host.broadcastIp || "",
        hostIp: targetIp,
        port: host.wolPort || 9,
      });

      setFeedbackTone("info");
      setMessage(
        res?.mode === "native_udp"
          ? `Pacote Wake-on-LAN enviado para ${host.hostname} (${res.mac}). Aguardando o PC iniciar...`
          : `Comando Wake-on-LAN enviado para ${host.hostname}. Aguardando o PC iniciar...`
      );

      setWakeStates((prev) => ({
        ...prev,
        [host.id]: { state: "waiting", detail: "Aguardando iniciar..." },
      }));

      const checkBoot = async () => {
        const probe = await probeSingleHost(host);
        if (probe.online) {
          clearWakeTimer(host.id);
          const updated = updateLinkedHostStatus(
            profileKey,
            { id: host.id },
            {
              lastStatus: "online",
              lastSeenAt: new Date().toISOString(),
              lanIp: probe.ip || host.lanIp,
              port: probe.port || host.port,
              macAddress: probe.macAddress || host.macAddress,
              broadcastIp: probe.broadcastIp || host.broadcastIp,
            }
          );
          setLinkedHosts(updated);
          haptic.success();
          setFeedbackTone("success");
          setMessage(`${host.hostname} iniciou e já está online!`);
          setWakeStates((prev) => ({
            ...prev,
            [host.id]: { state: "success", detail: "Online!" },
          }));
          setTimeout(() => {
            setWakeStates((prev) => {
              const next = { ...prev };
              delete next[host.id];
              return next;
            });
          }, 3000);
        }
      };

      const interval = setInterval(() => {
        if (!document.hidden) checkBoot();
      }, WOL_POLL_INTERVAL_MS);

      const timeout = setTimeout(() => {
        clearWakeTimer(host.id);
        setFeedbackTone("error");
        setMessage(
          `${host.hostname} não respondeu após o pacote WoL. Verifique o Wake-on-LAN na BIOS/Windows e a rede local.`
        );
        setWakeStates((prev) => ({
          ...prev,
          [host.id]: { state: "error", detail: "Sem resposta" },
        }));
      }, WOL_WAIT_TIMEOUT_MS);

      wakeTimersRef.current.set(host.id, { interval, timeout });
    } catch (err) {
      haptic.warn();
      setFeedbackTone("error");
      setMessage(err?.message || `Falha ao enviar Wake-on-LAN para ${host.hostname}.`);
      setWakeStates((prev) => ({
        ...prev,
        [host.id]: { state: "error", detail: "Falhou" },
      }));
    }
  }

  function handleRemoveHost(e, host) {
    e.stopPropagation();
    haptic.tap();
    clearWakeTimer(host.id);
    const updated = removeLinkedHost(profileKey, host.id);
    setLinkedHosts(updated);
    setFeedbackTone("info");
    setMessage(`"${host.hostname}" removido da lista local deste dispositivo.`);
  }

  async function handleClaim(e) {
    e.preventDefault();
    if (claiming) return;
    setClaiming(true);
    setMessage("");
    try {
      const claimed = await claimPairingCode(pairingCode);
      if (claimed?.host_id) {
        upsertLinkedHost(profileKey, {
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
      }
      setPairingCode("");
      await loadLinkedHosts();
      setFeedbackTone("success");
      setMessage("PC vinculado com sucesso ao seu perfil!");
    } catch (err) {
      haptic.warn();
      setFeedbackTone("error");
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
          <span className="host-selector-header__brand">
            <BrandMark size={14} />
            SyncRemote PC
          </span>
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
          <p>
            Seus PCs vinculados permanecem salvos mesmo desligados para ligar via Wake-on-LAN.
          </p>
        </div>

        {/* Lista persistente de PCs Vinculados (Nuvem + Perfil Local) */}
        <section className="host-section">
          <div className="host-section__head">
            <span>PCs Vinculados</span>
            <button
              type="button"
              className="host-refresh-btn"
              onClick={loadLinkedHosts}
              disabled={loadingHosts}
            >
              <RefreshCw size={14} className={loadingHosts ? "spin" : ""} />
              <span>Atualizar</span>
            </button>
          </div>

          {linkedHosts.length > 0 ? (
            <div className="host-cards">
              {linkedHosts.map((host) => {
                const online = host.lastStatus === "online";
                const wakeInfo = wakeStates[host.id];
                const isWaking =
                  wakeInfo?.state === "sending" || wakeInfo?.state === "waiting";
                const primaryAddr = host.lanIp || host.tailscaleIp || "Sem IP";
                const portSuffix =
                  host.port && String(host.port) !== String(DEFAULT_API_PORT)
                    ? `:${host.port}`
                    : "";
                const secondaryNet =
                  host.lanIp && host.tailscaleIp && host.lanIp !== host.tailscaleIp
                    ? ` · Remoto ${host.tailscaleIp}`
                    : "";

                return (
                  <div
                    key={host.id}
                    className={`host-card-wrap${online ? " is-online" : " is-offline"}`}
                  >
                    <button
                      type="button"
                      className={`host-card${online ? " is-online" : " is-offline"}`}
                      onClick={() => handlePickLinkedHost(host)}
                    >
                      <div className={`host-card__icon${online ? "" : " is-offline"}`}>
                        <Monitor size={22} />
                      </div>
                      <div className="host-card__info">
                        <strong>{host.hostname}</strong>
                        <span>
                          {primaryAddr}
                          {portSuffix}
                          {secondaryNet}
                        </span>
                        {host.macAddress && (
                          <span className="host-card__mac">MAC {host.macAddress}</span>
                        )}
                      </div>
                      <span
                        className={`host-badge${
                          online
                            ? " is-online"
                            : isWaking
                              ? " is-waking"
                              : " is-offline"
                        }`}
                      >
                        {online ? (
                          <>
                            <Wifi size={12} /> Online
                          </>
                        ) : isWaking ? (
                          <>
                            <Radio size={12} className="spin" /> {wakeInfo.detail}
                          </>
                        ) : (
                          <>
                            <WifiOff size={12} /> Desligado
                          </>
                        )}
                      </span>
                    </button>

                    {!online && (
                      <div className="host-card__actions">
                        <button
                          type="button"
                          className={`host-wol-btn${isWaking ? " is-waking" : ""}`}
                          onClick={(e) => handleWakeLinkedHost(e, host)}
                          disabled={isWaking || !host.macAddress}
                          title={
                            host.macAddress
                              ? `Enviar Magic Packet para ${host.macAddress}`
                              : "Conecte uma vez com o PC ligado para memorizar o MAC"
                          }
                        >
                          {wakeInfo?.state === "sending" ? (
                            <Loader2 size={14} className="spin" />
                          ) : wakeInfo?.state === "waiting" ? (
                            <Radio size={14} />
                          ) : wakeInfo?.state === "success" ? (
                            <CheckCircle2 size={14} />
                          ) : (
                            <Power size={14} />
                          )}
                          <span>
                            {wakeInfo?.detail ||
                              (host.macAddress ? "Ligar PC (WoL)" : "MAC não salvo")}
                          </span>
                        </button>

                        <button
                          type="button"
                          className="host-remove-btn"
                          onClick={(e) => handleRemoveHost(e, host)}
                          aria-label={`Remover ${host.hostname}`}
                          title="Remover PC da lista"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="host-empty">
              {loadingHosts
                ? "Carregando seus computadores..."
                : "Nenhum PC vinculado ainda. Use o código de 6 dígitos abaixo ou selecione uma máquina na rede local para salvá-la."}
            </p>
          )}

          {session && (
            <form className="host-pairing-form" onSubmit={handleClaim}>
              <label htmlFor="host-pair-code">
                <KeyRound size={13} />
                <span>Vincular novo PC (Código de 6 dígitos)</span>
              </label>
              <div className="host-pairing-row">
                <input
                  ref={codeInputRef}
                  id="host-pair-code"
                  className={codeGuided ? "is-guided" : undefined}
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
              <button
                ref={helpButtonRef}
                type="button"
                className="host-help-link"
                onClick={openGuide}
                aria-haspopup="dialog"
              >
                <CircleHelp size={15} aria-hidden="true" />
                <span>Como vincular um PC</span>
              </button>
            </form>
          )}
        </section>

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
          <div
            className={`host-feedback host-feedback--${feedbackTone}`}
            role={feedbackTone === "error" ? "alert" : "status"}
          >
            {message}
          </div>
        )}
      </main>

      {guide.open && <PairingGuide mode={guide.mode} onDismiss={handleGuideDismiss} />}
    </div>
  );
}
