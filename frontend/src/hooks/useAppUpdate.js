import { useCallback, useEffect, useRef, useState } from "react";
import { App as CapApp } from "@capacitor/app";
import { errorMessage, isNativeApp, systemApi } from "../api";
import {
  BUNDLED_APP_VERSION,
  DISTRIBUTION_CHANNEL,
  IS_PLAY_CHANNEL,
  cancelNativeApkDownload,
  checkNativeInstallPermission,
  cleanupNativeApkCache,
  compareSemver,
  downloadApkInBrowser,
  getDismissedUpdateVersion,
  getInstalledAppInfo,
  getLastUpdateCheckAt,
  installPendingNativeApk,
  isAutoUpdateEnabled,
  normalizeVersion,
  openNativeInstallPermissionSettings,
  setAutoUpdateEnabled,
  setDismissedUpdateVersion,
  setLastUpdateCheckAt,
  startNativeApkUpdate,
  subscribeNativeDownloadProgress,
} from "../lib/appUpdater";

const AUTO_CHECK_COOLDOWN_MS = 4 * 60 * 60 * 1000; // 4 horas entre checagens automáticas em background
const STARTUP_CHECK_DELAY_MS = 2200;

/**
 * Gerencia o ciclo completo de verificação, download com progresso real,
 * validação SHA-256 e disparo do instalador nativo Android para novas versões do APK.
 */
export function useAppUpdate({ pcOnline, authModalOpen = false, toast } = {}) {
  const native = isNativeApp();

  const [installedVersion, setInstalledVersion] = useState(
    () => normalizeVersion(BUNDLED_APP_VERSION) || "0.0.0"
  );
  const [distributionChannel, setDistributionChannel] = useState(DISTRIBUTION_CHANNEL);
  const [selfUpdateEnabled, setSelfUpdateEnabled] = useState(!IS_PLAY_CHANNEL);
  const [autoCheckEnabled, setAutoCheckEnabledState] = useState(() => !IS_PLAY_CHANNEL && isAutoUpdateEnabled());
  const [status, setStatus] = useState("idle"); // idle | checking | available | up_to_date | downloading | verifying | permission_required | installing | error
  const [updateInfo, setUpdateInfo] = useState(null);
  const [progress, setProgress] = useState({
    phase: "idle",
    progress: 0,
    downloadedBytes: 0,
    totalBytes: -1,
  });
  const [error, setError] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [lastCheckedAt, setLastCheckedAt] = useState(() => getLastUpdateCheckAt());

  const installedVersionRef = useRef(installedVersion);
  const statusRef = useRef(status);
  const toastRef = useRef(toast);
  const authModalOpenRef = useRef(authModalOpen);
  const hasAutoCheckedSessionRef = useRef(false);
  const checkingRef = useRef(false);

  useEffect(() => {
    installedVersionRef.current = installedVersion;
    statusRef.current = status;
    toastRef.current = toast;
    authModalOpenRef.current = authModalOpen;
  }, [installedVersion, status, toast, authModalOpen]);

  // Lê versão real instalada e canal de distribuição (sideload vs play) na inicialização
  useEffect(() => {
    let active = true;
    getInstalledAppInfo().then((info) => {
      if (!active) return;
      if (info?.versionName) {
        setInstalledVersion(info.versionName);
        installedVersionRef.current = info.versionName;
      }
      if (info?.distributionChannel) {
        setDistributionChannel(info.distributionChannel);
      }
      if (typeof info?.selfUpdateSupported === "boolean") {
        setSelfUpdateEnabled(info.selfUpdateSupported);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Escuta eventos de progresso nativos do AppUpdaterPlugin
  useEffect(() => {
    if (!native) return undefined;
    let handle = null;
    let cancelled = false;

    subscribeNativeDownloadProgress((payload) => {
      if (cancelled || !payload) return;
      const phase = payload.phase || "downloading";
      setProgress({
        phase,
        progress: Number.isFinite(Number(payload.progress)) ? Number(payload.progress) : -1,
        downloadedBytes: Number(payload.downloadedBytes) || 0,
        totalBytes: Number(payload.totalBytes) || -1,
      });
      if (phase === "downloading" || phase === "verifying" || phase === "installing" || phase === "permission_required") {
        setStatus(phase);
      }
    }).then((h) => {
      if (cancelled) {
        h?.remove?.();
      } else {
        handle = h;
      }
    });

    return () => {
      cancelled = true;
      handle?.remove?.();
    };
  }, [native]);

  const checkForUpdates = useCallback(
    async ({ force = false, silent = false, openIfAvailable = false } = {}) => {
      if (!selfUpdateEnabled || IS_PLAY_CHANNEL) return null;
      if (checkingRef.current) return null;
      if (statusRef.current === "downloading" || statusRef.current === "verifying") {
        return null;
      }

      checkingRef.current = true;
      setError("");
      if (!silent) {
        setStatus("checking");
      }

      try {
        const info = await getInstalledAppInfo();
        const currentVer = info?.versionName || installedVersionRef.current;
        if (currentVer && currentVer !== installedVersionRef.current) {
          setInstalledVersion(currentVer);
          installedVersionRef.current = currentVer;
        }

        let data = null;
        try {
          data = await systemApi.checkAppUpdate({
            currentVersion: currentVer,
            force,
          });
        } catch (hostErr) {
          // Fallback direto para GitHub Releases quando o PC está offline ou inacessível
          const ghRes = await fetch(
            "https://api.github.com/repos/IgorCarlosDias/GameLauncher/releases/latest",
            { headers: { Accept: "application/vnd.github+json" } }
          ).catch(() => null);

          if (!ghRes) throw hostErr;
          if (!ghRes.ok) {
            throw new Error(
              ghRes.status === 404 || ghRes.status === 403
                ? "Repositório GitHub privado ou sem releases públicas (HTTP " + ghRes.status + "). Torne as releases públicas para atualizar pelo app."
                : `Falha ao consultar GitHub Releases (HTTP ${ghRes.status}).`
            );
          }

          const release = await ghRes.json();
          const latestTag = normalizeVersion(release?.tag_name);
          const assets = Array.isArray(release?.assets) ? release.assets : [];
          const apkAsset = assets.find((a) => /^GameLauncher-v\d+\.\d+\.\d+-android\.apk$/i.test(a?.name || ""));
          const shaAsset = assets.find((a) => /-android\.apk\.sha256$/i.test(a?.name || ""));
          let sha256 = "";
          if (shaAsset?.browser_download_url) {
            try {
              const shaTxt = await (await fetch(shaAsset.browser_download_url)).text();
              const m = shaTxt.match(/\b([a-fA-F0-9]{64})\b/);
              if (m) sha256 = m[1].toLowerCase();
            } catch {
              // Ignora erro ao ler .sha256
            }
          }

          data = {
            success: Boolean(latestTag && apkAsset?.browser_download_url),
            currentVersion: currentVer,
            latestVersion: latestTag || currentVer,
            updateAvailable: Boolean(latestTag && compareSemver(latestTag, currentVer) > 0),
            source: "github_direct",
            fileName: apkAsset?.name || `GameLauncher-v${latestTag || currentVer}-android.apk`,
            sizeBytes: Number(apkAsset?.size) || 0,
            sha256,
            releaseTitle: release?.name || `GameLauncher v${latestTag || currentVer}`,
            releaseNotes: release?.body || "",
            releaseUrl: release?.html_url || "",
            githubDownloadUrl: apkAsset?.browser_download_url || "",
            downloadPath: apkAsset?.browser_download_url || "",
          };
        }

        const now = Date.now();
        setLastCheckedAt(now);
        setLastUpdateCheckAt(now);

        if (!data?.success) {
          throw new Error(data?.message || "Resposta inválida ao verificar atualizações.");
        }

        const latest = normalizeVersion(data.latestVersion);
        const hasNewer = Boolean(data.updateAvailable && latest && compareSemver(latest, currentVer) > 0);
        const normalizedPayload = {
          ...data,
          currentVersion: currentVer,
          latestVersion: latest || currentVer,
          updateAvailable: hasNewer,
        };

        setUpdateInfo(normalizedPayload);

        if (hasNewer) {
          setStatus("available");
          const dismissed = getDismissedUpdateVersion();
          const shouldAutoOpen =
            openIfAvailable || (native && !authModalOpenRef.current && dismissed !== latest);

          if (shouldAutoOpen) {
            setSheetOpen(true);
          } else if (!silent) {
            toastRef.current?.show(`Nova versão v${latest} disponível!`, "info");
          }
        } else {
          setStatus("up_to_date");
          // Limpa qualquer APK antigo deixado no cache após uma atualização bem-sucedida
          if (native) {
            cleanupNativeApkCache();
          }
          if (!silent) {
            toastRef.current?.show(`Você já está na versão mais recente (v${currentVer}).`, "success");
          }
        }

        return normalizedPayload;
      } catch (err) {
        const msg = errorMessage(err, "Não foi possível verificar atualizações.");
        if (!silent) {
          setError(msg);
          setStatus("error");
          toastRef.current?.show(msg, "error");
        }
        return null;
      } finally {
        checkingRef.current = false;
      }
    },
    [native, selfUpdateEnabled]
  );

  // Checagem automática silenciosa quando o PC fica online (com atraso para não atrasar abertura)
  useEffect(() => {
    if (!pcOnline || !autoCheckEnabled || authModalOpen) return undefined;
    if (hasAutoCheckedSessionRef.current) return undefined;

    const timer = setTimeout(() => {
      hasAutoCheckedSessionRef.current = true;
      checkForUpdates({ force: false, silent: true, openIfAvailable: false });
    }, STARTUP_CHECK_DELAY_MS);

    return () => clearTimeout(timer);
  }, [pcOnline, autoCheckEnabled, authModalOpen, checkForUpdates]);

  // Ao voltar do segundo plano no Android:
  // 1) Se estava aguardando permissão "Instalar apps desconhecidos", retoma instalação automaticamente!
  // 2) Se passou o cooldown de 4h, faz nova verificação silenciosa.
  useEffect(() => {
    if (!native) return undefined;
    let handle = null;
    let cancelled = false;

    CapApp.addListener("appStateChange", async ({ isActive }) => {
      if (!isActive || cancelled) return;

      if (statusRef.current === "permission_required") {
        const perm = await checkNativeInstallPermission();
        if (perm?.granted) {
          setStatus("installing");
          setError("");
          try {
            const res = await installPendingNativeApk();
            if (res?.status === "installer_launched") {
              toastRef.current?.show("Abrindo instalador do Android…", "info");
            }
          } catch (err) {
            const msg = errorMessage(err, "Não foi possível abrir o instalador do Android.");
            setError(msg);
            setStatus("error");
          }
        }
        return;
      }

      if (pcOnline && autoCheckEnabled && !authModalOpenRef.current) {
        const elapsed = Date.now() - getLastUpdateCheckAt();
        if (elapsed >= AUTO_CHECK_COOLDOWN_MS) {
          checkForUpdates({ force: false, silent: true, openIfAvailable: false });
        }
      }
    })
      .then((h) => {
        if (cancelled) {
          h?.remove?.();
        } else {
          handle = h;
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      handle?.remove?.();
    };
  }, [native, pcOnline, autoCheckEnabled, checkForUpdates]);

  const startUpdate = useCallback(async () => {
    if (!updateInfo?.downloadPath) {
      toastRef.current?.show("Informações do pacote de atualização indisponíveis.", "error");
      return;
    }

    setError("");
    setSheetOpen(true);

    if (!native) {
      setStatus("downloading");
      try {
        await downloadApkInBrowser({
          downloadPath: updateInfo.downloadPath,
          fileName: updateInfo.fileName || `GameLauncher-v${updateInfo.latestVersion}-android.apk`,
        });
        setStatus("available");
        toastRef.current?.show(`Download de ${updateInfo.fileName} iniciado!`, "success");
      } catch (err) {
        const msg = errorMessage(err, "Falha ao baixar o arquivo APK.");
        setError(msg);
        setStatus("error");
        toastRef.current?.show(msg, "error");
      }
      return;
    }

    setStatus("downloading");
    setProgress({
      phase: "downloading",
      progress: 0,
      downloadedBytes: 0,
      totalBytes: Number(updateInfo.sizeBytes) || -1,
    });

    try {
      const res = await startNativeApkUpdate({
        githubDownloadUrl: updateInfo.githubDownloadUrl || "",
        downloadPath: updateInfo.downloadPath,
        fileName: updateInfo.fileName || `GameLauncher-v${updateInfo.latestVersion}-android.apk`,
        sha256: updateInfo.sha256 || "",
      });

      if (res?.status === "permission_required") {
        setStatus("permission_required");
        toastRef.current?.show("Autorize 'Permitir desta fonte' para concluir a instalação.", "warning");
      } else {
        setStatus("installing");
        toastRef.current?.show("Instalador do Android aberto. Confirme para atualizar.", "info");
      }
    } catch (err) {
      const code = err?.code || "";
      if (code === "CANCELLED" || /cancelado/i.test(err?.message || "")) {
        setStatus("available");
        setProgress({ phase: "idle", progress: 0, downloadedBytes: 0, totalBytes: -1 });
        toastRef.current?.show("Download da atualização cancelado.", "info");
        return;
      }
      const msg = errorMessage(err, "Falha ao baixar e instalar atualização.");
      setError(msg);
      setStatus("error");
      toastRef.current?.show(msg, "error");
    }
  }, [native, updateInfo]);

  const cancelUpdate = useCallback(async () => {
    if (native) {
      await cancelNativeApkDownload();
    }
    setStatus(updateInfo?.updateAvailable ? "available" : "idle");
    setProgress({ phase: "idle", progress: 0, downloadedBytes: 0, totalBytes: -1 });
  }, [native, updateInfo]);

  const openPermissionSettings = useCallback(async () => {
    try {
      await openNativeInstallPermissionSettings();
    } catch (err) {
      toastRef.current?.show(
        errorMessage(err, "Não foi possível abrir as configurações do Android."),
        "error"
      );
    }
  }, []);

  const retryInstallPending = useCallback(async () => {
    setError("");
    try {
      const res = await installPendingNativeApk();
      if (res?.status === "permission_required") {
        setStatus("permission_required");
        toastRef.current?.show(
          "A permissão 'Permitir desta fonte' ainda precisa ser ativada nas Configurações.",
          "warning"
        );
      } else {
        setStatus("installing");
      }
    } catch (err) {
      const msg = errorMessage(err, "Não foi possível abrir o instalador do APK.");
      setError(msg);
      setStatus("error");
      toastRef.current?.show(msg, "error");
    }
  }, []);

  const dismissUpdate = useCallback(() => {
    if (updateInfo?.latestVersion) {
      setDismissedUpdateVersion(updateInfo.latestVersion);
    }
    setSheetOpen(false);
  }, [updateInfo]);

  const openSheet = useCallback(() => {
    setSheetOpen(true);
  }, []);

  const closeSheet = useCallback(() => {
    if (statusRef.current === "downloading" || statusRef.current === "verifying") {
      return;
    }
    setSheetOpen(false);
  }, []);

  const toggleAutoCheck = useCallback((enabled) => {
    const next = Boolean(enabled);
    setAutoCheckEnabledState(next);
    setAutoUpdateEnabled(next);
    if (next) {
      setDismissedUpdateVersion("");
    }
  }, []);

  const hasUpdate = selfUpdateEnabled && Boolean(updateInfo?.updateAvailable);
  const isBusy = status === "checking" || status === "downloading" || status === "verifying";

  return {
    isNative: native,
    distributionChannel,
    selfUpdateEnabled,
    installedVersion,
    autoCheckEnabled,
    status,
    updateInfo,
    hasUpdate,
    isBusy,
    progress,
    error,
    sheetOpen,
    lastCheckedAt,
    checkForUpdates,
    startUpdate,
    cancelUpdate,
    openPermissionSettings,
    retryInstallPending,
    dismissUpdate,
    openSheet,
    closeSheet,
    toggleAutoCheck,
  };
}
