import { useCallback, useEffect, useState } from "react";
import { App as CapApp } from "@capacitor/app";
import {
  buildWsUrl,
  getApiToken,
  hasAuthToken,
  hasServerHost,
  isNativeApp,
  notifyUnauthorized,
  onAuthTokenChange,
  onServerConfigChange,
} from "../api";

export const WS_STATE = {
  CONNECTED: "CONNECTED",
  CONNECTING: "CONNECTING",
  DISCONNECTED: "DISCONNECTED",
};

const BASE_RECONNECT_MS = 600;
const MAX_RECONNECT_MS = 10000;
const BACKOFF_FACTOR = 1.8;
const CLIENT_PING_INTERVAL_MS = 4000;
const STALE_CONNECTION_MS = 10000;
const PROBE_TIMEOUT_MS = 2500;

/**
 * Gerenciador Singleton de WebSocket com Autenticação via mensagem inicial (`{ type: "AUTH", token }`),
 * Reconexão Automática (Backoff Exponencial) e multiplexação de eventos.
 */
class WebSocketClientManager {
  constructor() {
    this.ws = null;
    this.state = WS_STATE.CONNECTING;
    this.retryAttempt = 0;
    this.reconnectTimer = null;
    this.pingInterval = null;
    this.probeTimer = null;
    this.lastReceivedAt = 0;
    this.started = false;
    this.awaitingApproval = false;

    /** @type {Set<(state: string) => void>} */
    this.stateListeners = new Set();
    /** @type {Map<string, Set<(payload: any) => void>>} */
    this.eventListeners = new Map();

    // Cache do último evento recebido por tipo para hidratação imediata de componentes
    this.lastEventByType = new Map();

    this.handleVisibilityChange = this.handleVisibilityChange.bind(this);
    this.handleResume = this.handleResume.bind(this);
    this.handleOnline = this.handleOnline.bind(this);
    this.handleOffline = this.handleOffline.bind(this);
  }

  start() {
    if (this.started || typeof window === "undefined") return;
    this.started = true;

    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    window.addEventListener("focus", this.handleResume);
    window.addEventListener("online", this.handleOnline);
    window.addEventListener("offline", this.handleOffline);

    if (isNativeApp()) {
      try {
        const reg = CapApp.addListener("appStateChange", ({ isActive }) => {
          if (isActive) this.handleResume();
        });
        if (reg && typeof reg.catch === "function") {
          reg.catch(() => {});
        }
      } catch {
        // Silencioso
      }
    }

    // Reconecta imediatamente sempre que o token de autenticação ou o endereço do host for atualizado
    const resetAndReconnect = (canConnect) => {
      this.dropSocket({ reconnect: false });
      if (canConnect && hasServerHost()) {
        this.scheduleReconnect(true);
      }
    };

    onAuthTokenChange((newToken) => {
      resetAndReconnect(Boolean(newToken));
    });

    onServerConfigChange(() => {
      this.lastEventByType.clear();
      resetAndReconnect(hasAuthToken());
    });

    this.connect();
  }

  clearProbeTimer() {
    if (this.probeTimer) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
  }

  resetSession() {
    this.lastEventByType.clear();
    this.dropSocket({ reconnect: false });
  }

  dropSocket({ reconnect = true } = {}) {
    this.clearProbeTimer();
    this.stopClientHeartbeat();
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      old.onopen = null;
      old.onmessage = null;
      old.onerror = null;
      old.onclose = null;
      try {
        old.close();
      } catch {
        // Silencioso
      }
    }
    this.setState(WS_STATE.DISCONNECTED);
    if (reconnect && hasAuthToken() && hasServerHost()) {
      this.scheduleReconnect(false);
    }
  }

  probeConnection(timeoutMs = PROBE_TIMEOUT_MS) {
    if (!this.ws) return false;
    if (this.ws.readyState === WebSocket.CLOSING || this.ws.readyState === WebSocket.CLOSED) {
      this.dropSocket({ reconnect: true });
      return false;
    }
    if (this.ws.readyState !== WebSocket.OPEN) return false;

    if (Date.now() - this.lastReceivedAt > STALE_CONNECTION_MS) {
      this.dropSocket({ reconnect: true });
      return false;
    }

    const sentAt = Date.now();
    this.send({ action: "PING", timestamp: sentAt });
    this.clearProbeTimer();
    this.probeTimer = setTimeout(() => {
      this.probeTimer = null;
      if (this.ws && this.lastReceivedAt < sentAt) {
        this.dropSocket({ reconnect: true });
      }
    }, timeoutMs);
    return true;
  }

  setState(nextState) {
    if (this.state === nextState) return;
    this.state = nextState;
    for (const listener of this.stateListeners) {
      try {
        listener(nextState);
      } catch {
        // Ignora erro em listener isolado
      }
    }
  }

  connect() {
    if (typeof window === "undefined") return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;

    if (!hasAuthToken() || !hasServerHost()) {
      this.setState(WS_STATE.DISCONNECTED);
      return;
    }

    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const wsUrl = buildWsUrl();
    if (!wsUrl) {
      this.setState(WS_STATE.DISCONNECTED);
      return;
    }

    if (this.retryAttempt === 0) {
      this.setState(WS_STATE.CONNECTING);
    }

    let socket;
    try {
      socket = new WebSocket(wsUrl);
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.retryAttempt = 0;
      this.lastReceivedAt = Date.now();
      const token = getApiToken();
      try {
        socket.send(JSON.stringify({ type: "AUTH", token }));
      } catch {
        this.dropSocket({ reconnect: true });
      }
    };

    socket.onmessage = (event) => {
      if (this.ws !== socket) return;
      this.lastReceivedAt = Date.now();
      this.clearProbeTimer();

      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }

      if (!data || typeof data !== "object") return;
      const type = String(data.type || "").toUpperCase();
      if (!type) return;

      // Celular de outra conta esperando aprovação no PC: não é token inválido,
      // então não abre a tela de login; o servidor fecha com 4003 e tentamos de novo.
      if (type === "AUTH_PENDING") {
        this.awaitingApproval = true;
        this.emit("AUTH_PENDING", data);
        return;
      }

      if (type === "AUTH_ERROR") {
        notifyUnauthorized("ws_401");
        this.dropSocket({ reconnect: false });
        return;
      }

      if (type === "AUTH_OK") {
        if (this.awaitingApproval) {
          this.awaitingApproval = false;
          this.emit("AUTH_APPROVED", {});
        }
        this.setState(WS_STATE.CONNECTED);
        this.startClientHeartbeat();
        return;
      }

      if (this.state !== WS_STATE.CONNECTED) {
        this.setState(WS_STATE.CONNECTED);
        this.startClientHeartbeat();
      }

      // Eventos transitivos/notificações (terminados em _EVENT) e heartbeats (HEARTBEAT/PONG)
      // não devem ser persistidos como snapshot para evitar replay enganoso enquanto offline.
      if (!type.endsWith("_EVENT") && type !== "HEARTBEAT" && type !== "PONG") {
        this.lastEventByType.set(type, data);
      }
      this.emit(type, data);
      this.emit("*", data);
    };

    socket.onerror = () => {
      // O evento onclose sempre dispara na sequência de um erro de rede
    };

    socket.onclose = (ev) => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.clearProbeTimer();
      this.stopClientHeartbeat();
      this.setState(WS_STATE.DISCONNECTED);
      if (ev?.code === 4001) {
        notifyUnauthorized("ws_401");
        return;
      }
      if (ev?.code === 4003) {
        // Aguardando aprovação: tenta de novo a cada poucos segundos (máx. 10s)
        this.retryAttempt = Math.max(this.retryAttempt, 3);
        this.scheduleReconnect();
        return;
      }
      if (hasAuthToken() && hasServerHost()) {
        this.scheduleReconnect();
      }
    };
  }

  scheduleReconnect(immediate = false) {
    clearTimeout(this.reconnectTimer);
    if (!hasAuthToken() || !hasServerHost()) {
      this.setState(WS_STATE.DISCONNECTED);
      return;
    }

    if (immediate) {
      this.retryAttempt = 0;
      this.setState(WS_STATE.CONNECTING);
      this.reconnectTimer = setTimeout(() => this.connect(), 50);
      return;
    }

    const expDelay = Math.min(
      MAX_RECONNECT_MS,
      Math.round(BASE_RECONNECT_MS * Math.pow(BACKOFF_FACTOR, this.retryAttempt))
    );
    const jitter = Math.floor(Math.random() * 220);
    const delay = Math.min(MAX_RECONNECT_MS, expDelay + jitter);

    this.retryAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      if (!document.hidden) {
        this.connect();
      } else {
        this.scheduleReconnect(false);
      }
    }, delay);
  }

  startClientHeartbeat() {
    this.stopClientHeartbeat();
    this.pingInterval = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.CLOSING) {
        this.dropSocket({ reconnect: true });
        return;
      }
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

      const elapsed = Date.now() - this.lastReceivedAt;
      if (elapsed > STALE_CONNECTION_MS) {
        this.dropSocket({ reconnect: true });
        return;
      }

      if (!document.hidden) {
        this.send({ action: "PING", timestamp: Date.now() });
      }
    }, CLIENT_PING_INTERVAL_MS);
  }

  stopClientHeartbeat() {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }

  handleVisibilityChange() {
    if (!document.hidden) {
      this.handleResume();
    }
  }

  handleResume() {
    if (document.hidden || !hasAuthToken() || !hasServerHost()) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      if (this.ws?.readyState === WebSocket.CLOSING) {
        this.dropSocket({ reconnect: false });
      }
      this.scheduleReconnect(true);
      return;
    }
    const alive = this.probeConnection(PROBE_TIMEOUT_MS);
    if (alive) {
      this.send({ action: "GET_STATE", timestamp: Date.now() });
    }
  }

  handleOnline() {
    if (hasAuthToken() && hasServerHost()) {
      this.scheduleReconnect(true);
    }
  }

  handleOffline() {
    this.dropSocket({ reconnect: false });
  }

  /** Bytes ainda na fila de envio do socket (0 sem conexão). Usado pelo trackpad para não empilhar movimentos. */
  get bufferedAmount() {
    return this.ws && this.ws.readyState === WebSocket.OPEN ? this.ws.bufferedAmount : 0;
  }

  send(payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      const text = typeof payload === "string" ? payload : JSON.stringify(payload);
      this.ws.send(text);
      return true;
    } catch {
      return false;
    }
  }

  emit(type, payload) {
    const set = this.eventListeners.get(type);
    if (!set || set.size === 0) return;
    for (const cb of set) {
      try {
        cb(payload);
      } catch {
        // Ignora erro individual
      }
    }
  }

  subscribeState(callback) {
    this.start();
    this.stateListeners.add(callback);
    callback(this.state);
    return () => {
      this.stateListeners.delete(callback);
    };
  }

  subscribeEvent(type, callback, { replayLast = true } = {}) {
    this.start();
    const key = String(type || "*").toUpperCase();
    if (!this.eventListeners.has(key)) {
      this.eventListeners.set(key, new Set());
    }
    const set = this.eventListeners.get(key);
    set.add(callback);

    if (replayLast && this.lastEventByType.has(key)) {
      try {
        callback(this.lastEventByType.get(key));
      } catch {
        // Silencioso
      }
    }

    return () => {
      set.delete(callback);
    };
  }

  reconnectNow() {
    this.start();
    if (!hasAuthToken() || !hasServerHost()) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const alive = this.probeConnection(PROBE_TIMEOUT_MS);
      if (alive) {
        this.send({ action: "GET_STATE", timestamp: Date.now() });
      }
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.CLOSING) {
      this.dropSocket({ reconnect: false });
    }
    this.scheduleReconnect(true);
  }
}

export const wsClient = new WebSocketClientManager();

/**
 * Hook React para consumir o canal WebSocket em tempo real.
 * Expõe `connectionState` ("CONNECTED" | "CONNECTING" | "DISCONNECTED"),
 * `sendMessage`, `subscribe`, `reconnect` e `probe`.
 */
export function resetWebSocketSession() {
  wsClient.resetSession();
}

export function useWebSocket() {
  const [connectionState, setConnectionState] = useState(() => wsClient.state);

  useEffect(() => {
    return wsClient.subscribeState(setConnectionState);
  }, []);

  const sendMessage = useCallback((payload) => wsClient.send(payload), []);

  const subscribe = useCallback(
    (eventType, handler, options) => wsClient.subscribeEvent(eventType, handler, options),
    []
  );

  const reconnect = useCallback(() => wsClient.reconnectNow(), []);
  const probe = useCallback((timeoutMs) => wsClient.probeConnection(timeoutMs), []);

  return {
    connectionState,
    isConnected: connectionState === WS_STATE.CONNECTED,
    isConnecting: connectionState === WS_STATE.CONNECTING,
    isDisconnected: connectionState === WS_STATE.DISCONNECTED,
    sendMessage,
    subscribe,
    reconnect,
    probe,
  };
}
