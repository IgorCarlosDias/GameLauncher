import { registerPlugin } from "@capacitor/core";
import { apiFetch, getServerConfig, isNativeApp } from "../api";

export const AUTO_UPDATE_ENABLED_KEY = "gamelauncher_auto_update_enabled";
export const DISMISSED_UPDATE_VERSION_KEY = "gamelauncher_update_dismissed_version";
export const LAST_UPDATE_CHECK_KEY = "gamelauncher_update_last_check_at";

const NativeAppUpdater = registerPlugin("AppUpdater");

export const DISTRIBUTION_CHANNEL =
  String(import.meta.env.VITE_DISTRIBUTION_CHANNEL || "sideload").trim().toLowerCase() === "play"
    ? "play"
    : "sideload";
export const IS_PLAY_CHANNEL = DISTRIBUTION_CHANNEL === "play";
export const BUNDLED_APP_VERSION = String(import.meta.env.VITE_APP_VERSION || "0.0.0").replace(/^v/i, "");

const ALLOWED_GITHUB_HOSTS = new Set([
  "github.com",
  "api.github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

export function isOfficialGithubHttpsUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || "").trim());
    return parsed.protocol === "https:" && ALLOWED_GITHUB_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function normalizeVersion(raw) {
  const match = String(raw || "")
    .trim()
    .match(/^v?(\d+)\.(\d+)\.(\d+)/);
  if (!match) return "";
  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`;
}

export function compareSemver(a, b) {
  const na = normalizeVersion(a);
  const nb = normalizeVersion(b);
  if (!na && !nb) return 0;
  if (!na) return -1;
  if (!nb) return 1;
  const pa = na.split(".").map(Number);
  const pb = nb.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function isAutoUpdateEnabled() {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(AUTO_UPDATE_ENABLED_KEY);
    return raw === null ? true : raw !== "false";
  } catch {
    return true;
  }
}

export function setAutoUpdateEnabled(enabled) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(AUTO_UPDATE_ENABLED_KEY, enabled ? "true" : "false");
  } catch {
    // Silencioso
  }
}

export function getDismissedUpdateVersion() {
  if (typeof window === "undefined") return "";
  try {
    return normalizeVersion(window.localStorage.getItem(DISMISSED_UPDATE_VERSION_KEY) || "");
  } catch {
    return "";
  }
}

export function setDismissedUpdateVersion(version) {
  if (typeof window === "undefined") return;
  const normalized = normalizeVersion(version);
  try {
    if (!normalized) {
      window.localStorage.removeItem(DISMISSED_UPDATE_VERSION_KEY);
    } else {
      window.localStorage.setItem(DISMISSED_UPDATE_VERSION_KEY, normalized);
    }
  } catch {
    // Silencioso
  }
}

export function getLastUpdateCheckAt() {
  if (typeof window === "undefined") return 0;
  try {
    return Number(window.localStorage.getItem(LAST_UPDATE_CHECK_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function setLastUpdateCheckAt(timestamp = Date.now()) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LAST_UPDATE_CHECK_KEY, String(timestamp));
  } catch {
    // Silencioso
  }
}

/**
 * Obtém a versão real instalada no Android (via PackageInfo) ou a versão do bundle Vite na Web.
 */
export async function getInstalledAppInfo() {
  const fallback = {
    versionName: normalizeVersion(BUNDLED_APP_VERSION) || "0.0.0",
    versionCode: 0,
    canInstallPackages: !IS_PLAY_CHANNEL,
    distributionChannel: DISTRIBUTION_CHANNEL,
    selfUpdateSupported: !IS_PLAY_CHANNEL,
    isNative: isNativeApp(),
  };

  if (!isNativeApp()) {
    return fallback;
  }

  try {
    const info = await NativeAppUpdater.getAppInfo();
    const nativeVersion = normalizeVersion(info?.versionName);
    const nativeChannel =
      String(info?.distributionChannel || DISTRIBUTION_CHANNEL).toLowerCase() === "play"
        ? "play"
        : "sideload";
    const selfUpdateSupported =
      !IS_PLAY_CHANNEL && nativeChannel !== "play" && info?.selfUpdateSupported !== false;
    return {
      versionName: nativeVersion || fallback.versionName,
      versionCode: Number(info?.versionCode) || 0,
      canInstallPackages: selfUpdateSupported && info?.canInstallPackages !== false,
      distributionChannel: IS_PLAY_CHANNEL ? "play" : nativeChannel,
      selfUpdateSupported,
      sdkInt: Number(info?.sdkInt) || 0,
      isNative: true,
    };
  } catch {
    return fallback;
  }
}

export function buildApkDownloadUrl(downloadPath) {
  const cleanPath = String(downloadPath || "/system/app-update/download").trim();
  if (/^https?:\/\//i.test(cleanPath)) return cleanPath;
  const { apiBase } = getServerConfig();
  if (!apiBase) return "";
  return `${apiBase.replace(/\/+$/, "")}${cleanPath.startsWith("/") ? cleanPath : `/${cleanPath}`}`;
}

export async function startNativeApkUpdate({ githubDownloadUrl = "", downloadPath = "", fileName, sha256 = "" }) {
  if (IS_PLAY_CHANNEL) {
    throw new Error("Atualizações externas via GitHub estão desabilitadas na build Google Play.");
  }
  const url = String(githubDownloadUrl || "").trim() || buildApkDownloadUrl(downloadPath);
  if (!isOfficialGithubHttpsUrl(url)) {
    throw new Error(
      "URL de atualização bloqueada: apenas downloads HTTPS oficiais do GitHub (github.com / objects.githubusercontent.com) são permitidos."
    );
  }
  const cleanSha = String(sha256 || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanSha)) {
    throw new Error(
      "Checksum SHA-256 obrigatório não encontrado para esta release. Instalação bloqueada por segurança."
    );
  }
  return NativeAppUpdater.downloadAndInstall({
    url,
    fileName: fileName || "SyncRemotePC-update.apk",
    expectedSha256: cleanSha,
  });
}

export async function installPendingNativeApk() {
  return NativeAppUpdater.installPendingApk();
}

export async function checkNativeInstallPermission() {
  if (!isNativeApp()) return { granted: true };
  try {
    return await NativeAppUpdater.canInstallPackages();
  } catch {
    return { granted: true };
  }
}

export async function openNativeInstallPermissionSettings() {
  return NativeAppUpdater.openInstallPermissionSettings();
}

export async function cancelNativeApkDownload() {
  try {
    return await NativeAppUpdater.cancelDownload();
  } catch {
    return { cancelled: false };
  }
}

export async function cleanupNativeApkCache() {
  if (!isNativeApp()) return { cleaned: 0 };
  try {
    return await NativeAppUpdater.cleanupCache();
  } catch {
    return { cleaned: 0 };
  }
}

export async function subscribeNativeDownloadProgress(callback) {
  if (!isNativeApp()) return null;
  try {
    return await NativeAppUpdater.addListener("downloadProgress", callback);
  } catch {
    return null;
  }
}

/**
 * Fallback seguro para navegador Web: baixa o APK com Bearer Token (sem expor token na URL)
 * e inicia o salvamento local no dispositivo.
 */
export async function downloadApkInBrowser({ downloadPath, fileName = "SyncRemotePC-android.apk" }) {
  const url = buildApkDownloadUrl(downloadPath);
  if (!url) {
    throw new Error("Endereço do servidor não configurado.");
  }
  const resp = await apiFetch(url, { method: "GET" });
  if (!resp.ok) {
    throw new Error(`Falha ao baixar o APK (HTTP ${resp.status}).`);
  }
  const blob = await resp.blob();
  const blobUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
  }
}
