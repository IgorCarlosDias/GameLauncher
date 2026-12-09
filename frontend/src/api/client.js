import axios from "axios";
import { registerPlugin } from "@capacitor/core";

export const NativeSecureStorage = registerPlugin("SecureStorage");

/**
 * Cliente HTTP único do app, gerenciador de Token Bearer (`gamelauncher_auth_token`)
 * e wrapper centralizado `apiFetch`.
 */

export const AUTH_TOKEN_STORAGE_KEY = "gamelauncher_auth_token";
export const SERVER_CONFIG_STORAGE_KEY = "gamelauncher_server_config";

export const DEFAULT_API_PORT = String(import.meta.env.VITE_API_PORT || "3060").trim();
export const ENV_DEFAULT_HOST = (() => {
  const raw = String(import.meta.env.VITE_SERVER_IP || "").trim();
  if (!raw || raw === "localhost" || raw === "127.0.0.1" || raw === "::1") return "";
  return raw;
})();

/**
 * Detecta se o frontend está rodando empacotado nativamente via Capacitor (APK Android / iOS).
 */
export function isNativeApp() {
  if (typeof window === "undefined") return false;
  const cap = window.Capacitor;
  if (cap && typeof cap.isNativePlatform === "function") {
    return Boolean(cap.isNativePlatform());
  }
  const proto = window.location?.protocol || "";
  return proto === "capacitor:" || proto === "file:";
}

/**
 * Analisa e normaliza um endereço de servidor informado pelo usuário
 * (ex: "192.168.1.50", "192.168.1.50:3060", "100.80.1.2" ou "https://meu-pc.ts.net").
 */
export function parseServerInput(rawInput, fallbackPort = DEFAULT_API_PORT) {
  const trimmed = String(rawInput || "").trim();
  if (!trimmed) return null;

  const hasExplicitScheme = /^https?:\/\//i.test(trimmed);
  const looksLikeHttpsHost = /\.ts\.net(:|\/|$)/i.test(trimmed);
  const defaultScheme = looksLikeHttpsHost ? "https://" : "http://";
  const candidate = hasExplicitScheme ? trimmed : `${defaultScheme}${trimmed}`;

  try {
    const parsed = new URL(candidate);
    const host = parsed.hostname.trim();
    if (!host) return null;

    const protocol = parsed.protocol === "https:" ? "https:" : "http:";
    let port = parsed.port;
    if (!port && (!hasExplicitScheme && protocol === "http:")) {
      port = String(fallbackPort || DEFAULT_API_PORT).trim();
    }

    return { protocol, host, port };
  } catch {
    return null;
  }
}

function readStoredServerConfig() {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SERVER_CONFIG_STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || typeof data.host !== "string" || !data.host.trim()) return null;
    const protocol = data.protocol === "https:" ? "https:" : "http:";
    const host = data.host.trim();
    const port = data.port !== undefined && data.port !== null ? String(data.port).trim() : DEFAULT_API_PORT;
    return { protocol, host, port };
  } catch {
    return null;
  }
}

function computeEndpoints() {
  const stored = readStoredServerConfig();
  if (stored) {
    const authority = stored.port ? `${stored.host}:${stored.port}` : stored.host;
    const wsProto = stored.protocol === "https:" ? "wss:" : "ws:";
    return {
      host: stored.host,
      port: stored.port,
      protocol: stored.protocol,
      apiBase: `${stored.protocol}//${authority}`,
      wsUrl: `${wsProto}//${authority}/ws`,
      isCustom: true,
      configured: true,
    };
  }

  const native = isNativeApp();
  const hasWebLocation =
    !native && typeof window !== "undefined" && Boolean(window.location?.hostname);

  if (hasWebLocation) {
    const protocol = window.location.protocol === "https:" ? "https:" : "http:";
    const host = window.location.hostname;
    const port = DEFAULT_API_PORT;
    const wsProto = protocol === "https:" ? "wss:" : "ws:";
    return {
      host,
      port,
      protocol,
      apiBase: `${protocol}//${host}:${port}`,
      wsUrl: `${wsProto}//${host}:${port}/ws`,
      isCustom: false,
      configured: true,
    };
  }

  // Modo APK Nativo sem host salvo ainda: usa VITE_SERVER_IP (se não for loopback) ou aguarda pareamento
  if (ENV_DEFAULT_HOST) {
    const parsedEnv = parseServerInput(ENV_DEFAULT_HOST, DEFAULT_API_PORT);
    if (parsedEnv) {
      const authority = parsedEnv.port ? `${parsedEnv.host}:${parsedEnv.port}` : parsedEnv.host;
      const wsProto = parsedEnv.protocol === "https:" ? "wss:" : "ws:";
      return {
        host: parsedEnv.host,
        port: parsedEnv.port,
        protocol: parsedEnv.protocol,
        apiBase: `${parsedEnv.protocol}//${authority}`,
        wsUrl: `${wsProto}//${authority}/ws`,
        isCustom: false,
        configured: true,
      };
    }
  }

  if (native) {
    return {
      host: "",
      port: DEFAULT_API_PORT,
      protocol: "http:",
      apiBase: "",
      wsUrl: "",
      isCustom: false,
      configured: false,
    };
  }

  const fallbackHost = "localhost";
  return {
    host: fallbackHost,
    port: DEFAULT_API_PORT,
    protocol: "http:",
    apiBase: import.meta.env.VITE_API_URL || `http://${fallbackHost}:${DEFAULT_API_PORT}`,
    wsUrl: `ws://${fallbackHost}:${DEFAULT_API_PORT}/ws`,
    isCustom: false,
    configured: true,
  };
}

let currentEndpoints = computeEndpoints();

export let SERVER_HOST = currentEndpoints.host;
export let API_BASE = currentEndpoints.apiBase;
export let WS_URL = currentEndpoints.wsUrl;

/** @type {Set<(endpoints: ReturnType<typeof computeEndpoints>) => void>} */
const serverConfigListeners = new Set();

export function getServerConfig() {
  return { ...currentEndpoints };
}

export function hasServerHost() {
  return Boolean(currentEndpoints.configured && currentEndpoints.host && currentEndpoints.apiBase);
}

export function onServerConfigChange(callback) {
  serverConfigListeners.add(callback);
  return () => serverConfigListeners.delete(callback);
}

function refreshEndpoints() {
  currentEndpoints = computeEndpoints();
  SERVER_HOST = currentEndpoints.host;
  API_BASE = currentEndpoints.apiBase;
  WS_URL = currentEndpoints.wsUrl;
  if (http?.defaults) {
    http.defaults.baseURL = API_BASE;
  }
  for (const cb of serverConfigListeners) {
    try {
      cb({ ...currentEndpoints });
    } catch {
      // Silencioso
    }
  }
  return { ...currentEndpoints };
}

export function setServerConfig(rawInput, explicitPort) {
  const parsed =
    typeof rawInput === "object" && rawInput !== null
      ? parseServerInput(
          rawInput.protocol === "https:"
            ? `https://${rawInput.host}${rawInput.port ? `:${rawInput.port}` : ""}`
            : `${rawInput.host}`,
          rawInput.port || explicitPort || DEFAULT_API_PORT
        )
      : parseServerInput(rawInput, explicitPort || DEFAULT_API_PORT);

  if (!parsed) return null;

  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(SERVER_CONFIG_STORAGE_KEY, JSON.stringify(parsed));
    } catch {
      // Ignora falha de escrita em storage restrito
    }
  }

  return refreshEndpoints();
}

export function clearServerConfig() {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(SERVER_CONFIG_STORAGE_KEY);
    } catch {
      // Silencioso
    }
  }
  return refreshEndpoints();
}

const WOL_RELAY_URL = import.meta.env.VITE_WOL_RELAY_URL || "";

/**
 * Armazenamento seguro de token:
 * - No Android nativo (Capacitor): usa Android Keystore (AES-256-GCM) via SecureStoragePlugin
 *   e remove qualquer legado do localStorage.
 * - Na Web: usa exclusivamente sessionStorage (curta duração por sessão de navegador), sem XOR fixo.
 */
function readInitialWebToken() {
  if (typeof window === "undefined") return "";
  try {
    // Limpa eventual token legado gravado com XOR fraco no localStorage
    const legacy = window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    if (legacy) {
      window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    }
    const session = window.sessionStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    return session && session.trim() ? session.trim() : "";
  } catch {
    return "";
  }
}

let apiToken = isNativeApp() ? "" : readInitialWebToken();

/** @type {Set<(info: { reason: string }) => void>} */
const unauthorizedListeners = new Set();
/** @type {Set<(token: string) => void>} */
const tokenChangeListeners = new Set();

function emitTokenChange(token) {
  for (const cb of tokenChangeListeners) {
    try {
      cb(token);
    } catch {
      // Silencioso
    }
  }
}

// Hidrata token do Android Keystore (SecureStoragePlugin) na inicialização nativa
if (typeof window !== "undefined" && isNativeApp()) {
  try {
    window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {}
  NativeSecureStorage.get({ key: AUTH_TOKEN_STORAGE_KEY })
    .then((res) => {
      const stored = String(res?.value || "").trim();
      if (stored && !apiToken) {
        apiToken = stored;
        emitTokenChange(stored);
      }
    })
    .catch(() => {});
}

export function getApiToken() {
  return apiToken;
}

export function hasAuthToken() {
  return Boolean(apiToken && apiToken.trim());
}

export function setApiToken(token, { remember = true } = {}) {
  const clean = String(token || "").trim();
  apiToken = clean;

  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
      if (isNativeApp()) {
        if (!clean || !remember) {
          NativeSecureStorage.remove({ key: AUTH_TOKEN_STORAGE_KEY }).catch(() => {});
        } else {
          NativeSecureStorage.set({ key: AUTH_TOKEN_STORAGE_KEY, value: clean }).catch(() => {});
        }
      } else if (!clean) {
        window.sessionStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
      } else {
        // Na Web, tokens permanecem curtos na sessão do navegador (sessionStorage)
        window.sessionStorage.setItem(AUTH_TOKEN_STORAGE_KEY, clean);
      }
    } catch {
      // Ignora falha de escrita em storage privado
    }
  }

  emitTokenChange(clean);
}

export function onUnauthorized(callback) {
  unauthorizedListeners.add(callback);
  return () => unauthorizedListeners.delete(callback);
}

export function onAuthTokenChange(callback) {
  tokenChangeListeners.add(callback);
  return () => tokenChangeListeners.delete(callback);
}

export function notifyUnauthorized(reason = "unauthorized") {
  for (const cb of unauthorizedListeners) {
    try {
      cb({ reason });
    } catch {
      // Silencioso
    }
  }
}

export function buildWsUrl() {
  // Segurança (A2): nunca envia token na query string; autenticação ocorre via mensagem inicial { type: "AUTH", token }.
  return WS_URL || "";
}

/**
 * Função utilitária de fetch centralizada (`apiFetch`) que injeta automaticamente
 * o cabeçalho `Authorization: Bearer <TOKEN>` e trata respostas `401 Unauthorized`.
 */
export async function apiFetch(endpoint, options = {}) {
  const isFullUrl = /^https?:\/\//i.test(String(endpoint || ""));
  const baseUrl = options.baseUrl || API_BASE;
  if (!isFullUrl && !baseUrl) {
    throw new Error("Endereço do PC Host não configurado.");
  }
  const url = isFullUrl
    ? endpoint
    : `${baseUrl}${String(endpoint || "").startsWith("/") ? "" : "/"}${endpoint}`;

  const headers = new Headers(options.headers || {});
  const token = getApiToken();
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
    headers.set("x-api-token", token);
  }

  let body = options.body;
  if (
    body &&
    typeof body === "object" &&
    !(body instanceof FormData) &&
    !(body instanceof Blob) &&
    !(body instanceof ArrayBuffer)
  ) {
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    body = JSON.stringify(body);
  }

  const { baseUrl: _baseUrl, skipAuthPrompt, ...fetchOpts } = options;
  const response = await fetch(url, {
    ...fetchOpts,
    headers,
    body,
  });

  if (response.status === 401 && !skipAuthPrompt) {
    notifyUnauthorized("http_401");
  }

  return response;
}

function attachToken(config) {
  if (apiToken) {
    config.headers = config.headers || {};
    config.headers.Authorization = `Bearer ${apiToken}`;
    config.headers["x-api-token"] = apiToken;
  }
  return config;
}

function attachBaseAndToken(config) {
  if (!API_BASE && !/^https?:\/\//i.test(String(config.url || ""))) {
    return Promise.reject(new Error("Endereço do PC Host não configurado."));
  }
  config.baseURL = API_BASE;
  return attachToken(config);
}

function handleAxiosResponseError(error) {
  if (error?.response?.status === 401 && !error?.config?.skipAuthPrompt) {
    notifyUnauthorized("axios_401");
  }
  return Promise.reject(error);
}

// SettingsPage e AchievementsModal usam o axios global
axios.interceptors.request.use(attachToken);
axios.interceptors.response.use((r) => r, handleAxiosResponseError);

export const http = axios.create({ baseURL: API_BASE, timeout: 12000 });
http.interceptors.request.use(attachBaseAndToken);
http.interceptors.response.use((r) => r, handleAxiosResponseError);

export const wakeHttp = WOL_RELAY_URL
  ? (() => {
      const instance = axios.create({ baseURL: WOL_RELAY_URL, timeout: 8000 });
      instance.interceptors.request.use(attachToken);
      instance.interceptors.response.use((r) => r, handleAxiosResponseError);
      return instance;
    })()
  : http;

export const coverUrl = (file) => (file && API_BASE ? `${API_BASE}/covers/${file}` : null);

export function errorMessage(err, fallback) {
  const raw = String(err?.message || "");
  if (/cleartext/i.test(raw)) {
    return "Conexão HTTP bloqueada pela política de segurança do Android. Use Tailscale HTTPS (https://<seu-pc>.ts.net) ou verifique a configuração TLS/IP do host.";
  }
  return err?.response?.data?.message || fallback;
}

export function diagnoseHostConnectionError(err, targetHost = "", protocol = "http:") {
  const raw = String(err?.message || "");
  if (/cleartext/i.test(raw)) {
    return `Conexão HTTP para ${targetHost || "o host"} bloqueada pela política cleartext do Android. Use Tailscale HTTPS (https://<seu-pc>.ts.net) ou configure TLS no PC.`;
  }
  if (protocol === "http:" && isNativeApp() && /failed to fetch|network error/i.test(raw)) {
    return `Não foi possível alcançar ${targetHost || "o PC"} via HTTP. Verifique se ambos estão na mesma rede local/VPN ou conecte via Tailscale HTTPS (https://<seu-pc>.ts.net).`;
  }
  return err?.message || "Falha ao conectar ao computador.";
}
