import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, getServerConfig, hasServerHost, onServerConfigChange } from "../api";
import { haptic } from "../lib/haptics";
import {
  getActiveLinkedHost,
  resolveHostTargetIp,
  updateLinkedHostStatus,
  upsertLinkedHost,
} from "../lib/linkedHosts";
import { syncLearnedWolConfig, triggerWakeOnLan } from "../lib/wol";
import { useWebSocket, WS_STATE } from "./useWebSocket";

const WAKE_RETRY_MS = 2500;
const WAKE_TIMEOUT_MS = 90_000;

/**
 * Estado de conectividade do PC em tempo real via WebSocket + Wake-on-LAN.
 * connectionState: "CONNECTED" | "CONNECTING" | "DISCONNECTED"
 * status:          "checking"  | "online"     | "offline"
 * wakeState:       "idle" | "sending" | "waiting" | "success" | "error"
 */
export function usePcStatus({ profileKey = "local", toast, onOnline, onMissingWolMac }) {
  const { connectionState, subscribe, reconnect, probe } = useWebSocket();

  const [status, setStatus] = useState("checking");
  const [info, setInfo] = useState(null);
  const [wakeState, setWakeState] = useState("idle");
  const [lastLiveAckAt, setLastLiveAckAt] = useState(0);

  const statusRef = useRef("checking");
  const wakeStateRef = useRef("idle");
  const wakeSentAtRef = useRef(0);
  const onOnlineRef = useRef(onOnline);
  const onMissingWolMacRef = useRef(onMissingWolMac);

  useEffect(() => {
    onOnlineRef.current = onOnline;
  }, [onOnline]);

  useEffect(() => {
    onMissingWolMacRef.current = onMissingWolMac;
  }, [onMissingWolMac]);

  useEffect(() => {
    wakeStateRef.current = wakeState;
  }, [wakeState]);

  const applyStatus = useCallback(
    (next) => {
      const prev = statusRef.current;
      if (prev === next) return;
      statusRef.current = next;
      setStatus(next);

      // Atualiza apenas o status (online/offline) no cadastro persistente do perfil, sem remover o host
      if (next === "online" || next === "offline") {
        const activeHost = getActiveLinkedHost(profileKey);
        const cfg = getServerConfig();
        const matcher = activeHost
          ? { id: activeHost.id }
          : cfg.host
            ? { lanIp: cfg.host, port: cfg.port }
            : null;
        if (matcher) {
          updateLinkedHostStatus(profileKey, matcher, {
            lastStatus: next,
            ...(next === "online" ? { lastSeenAt: new Date().toISOString() } : {}),
          });
        }
      }

      if (next === "online") {
        onOnlineRef.current?.({ recovered: prev === "offline" });
      }
    },
    [profileKey]
  );

  // Limpa metadados cacheados quando o IP/Host de destino é alterado pelo usuário
  useEffect(() => {
    return onServerConfigChange(() => {
      setInfo(null);
      applyStatus(hasServerHost() ? "checking" : "offline");
    });
  }, [applyStatus]);

  // Sincroniza o estado do PC instantaneamente a partir do canal WebSocket
  useEffect(() => {
    if (connectionState === WS_STATE.CONNECTED) {
      applyStatus("online");
    } else if (connectionState === WS_STATE.DISCONNECTED) {
      applyStatus("offline");
    } else if (statusRef.current === "checking") {
      setStatus("checking");
    }
  }, [connectionState, applyStatus]);

  // Hidrata metadados salvos (sem marcar o PC como online) e escuta pacotes ao vivo
  useEffect(() => {
    const applyHostMetadata = (payload) => {
      if (!payload) return;
      if (payload.macAddress) {
        syncLearnedWolConfig({
          mac: payload.macAddress,
          broadcastIp: payload.broadcastIp,
        });
      }
      if (payload.serverIp || payload.macAddress || payload.hostname) {
        const cfg = getServerConfig();
        const activeHost = getActiveLinkedHost(profileKey);
        upsertLinkedHost(profileKey, {
          id: activeHost?.id,
          hostname: payload.hostname || activeHost?.hostname,
          lanIp: payload.serverIp || activeHost?.lanIp || cfg.host,
          tailscaleIp: payload.tailscaleIp || activeHost?.tailscaleIp,
          broadcastIp: payload.broadcastIp || activeHost?.broadcastIp,
          port: String(payload.port || activeHost?.port || cfg.port || ""),
          macAddress: payload.macAddress || activeHost?.macAddress,
          lastStatus: statusRef.current === "online" ? "online" : activeHost?.lastStatus || "offline",
          lastSeenAt:
            statusRef.current === "online"
              ? new Date().toISOString()
              : activeHost?.lastSeenAt || "",
        });
      }
      if (payload.serverIp || payload.hostname || payload.games !== undefined) {
        setInfo((prev) => ({
          ...prev,
          status: "online",
          hostname: payload.hostname || prev?.hostname,
          serverIp: payload.serverIp || prev?.serverIp,
          port: payload.port || prev?.port,
          frontendPort: payload.frontendPort || prev?.frontendPort,
          macAddress: payload.macAddress || prev?.macAddress,
          games: payload.games ?? prev?.games,
        }));
      }
    };

    const handleLiveAck = (payload) => {
      applyHostMetadata(payload);
      setLastLiveAckAt(Date.now());
      applyStatus("online");
    };

    const unsubHydrate = subscribe("HOST_STATUS", applyHostMetadata, { replayLast: true });
    const unsubHost = subscribe("HOST_STATUS", handleLiveAck, { replayLast: false });
    const unsubHb = subscribe("HEARTBEAT", handleLiveAck, { replayLast: false });
    const unsubPong = subscribe("PONG", handleLiveAck, { replayLast: false });

    return () => {
      unsubHydrate();
      unsubHost();
      unsubHb();
      unsubPong();
    };
  }, [subscribe, applyStatus, profileKey]);

  // Durante aguardo de Wake-on-LAN, acelera tentativas de reconexão do WebSocket
  // e exige resposta ao vivo posterior ao envio para evitar falso positivo em socket zumbi
  useEffect(() => {
    if (wakeState !== "waiting") return undefined;

    if (status === "online" && lastLiveAckAt >= wakeSentAtRef.current) {
      setWakeState("success");
      haptic.success();
      toast.show("PC ligado e pronto!", "success");
      return undefined;
    }

    const retryInterval = setInterval(() => {
      if (!document.hidden) reconnect();
    }, WAKE_RETRY_MS);

    const timeout = setTimeout(() => {
      setWakeState("error");
      toast.show("O PC não respondeu. Verifique o WoL na BIOS e no Windows.", "warning");
    }, WAKE_TIMEOUT_MS);

    return () => {
      clearInterval(retryInterval);
      clearTimeout(timeout);
    };
  }, [wakeState, status, lastLiveAckAt, reconnect, toast]);

  useEffect(() => {
    if (wakeState === "success" || wakeState === "error") {
      const reset = setTimeout(() => setWakeState("idle"), 2600);
      return () => clearTimeout(reset);
    }
    return undefined;
  }, [wakeState]);

  const wake = useCallback(async () => {
    const current = wakeStateRef.current;
    if (current === "sending" || current === "waiting") return;

    haptic.confirm();
    setWakeState("sending");
    try {
      const activeHost = getActiveLinkedHost(profileKey);
      const result = await triggerWakeOnLan(
        activeHost
          ? {
              mac: activeHost.macAddress,
              broadcastIp: activeHost.broadcastIp,
              hostIp: resolveHostTargetIp(activeHost),
              port: activeHost.wolPort || 9,
            }
          : null
      );
      wakeSentAtRef.current = Date.now();
      setWakeState("waiting");
      toast.show(
        result?.mode === "native_udp"
          ? `Magic Packet enviado via Wi-Fi (${result.mac}). Aguardando o PC ligar…`
          : "Wake-on-LAN enviado. Aguardando o PC ligar…",
        "info"
      );
      if (statusRef.current === "online") {
        probe(2000);
      }
    } catch (err) {
      if (err?.code === "MISSING_WOL_MAC") {
        setWakeState("idle");
        haptic.warn();
        toast.show("Informe o endereço MAC do PC para ligá-lo remotamente.", "warning");
        onMissingWolMacRef.current?.();
        return;
      }
      setWakeState("error");
      haptic.warn();
      toast.show(errorMessage(err, err?.message || "Falha ao enviar Wake-on-LAN"), "error");
    }
  }, [profileKey, toast, probe]);

  return {
    status,
    connectionState,
    online: status === "online",
    offline: status === "offline",
    checking: status === "checking",
    waking: wakeState === "sending" || wakeState === "waiting",
    info,
    wakeState,
    wake,
    recheck: reconnect,
    probe,
  };
}
