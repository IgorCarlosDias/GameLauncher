import React, { lazy, Suspense, useState, useCallback, useRef, useEffect } from "react";
import { ToastProvider } from "./context/ToastProvider";
import { useToast } from "./hooks/useToast";
import { useRoute } from "./hooks/useRoute";
import { usePcStatus } from "./hooks/usePcStatus";
import { useGameLibrary } from "./hooks/useGameLibrary";
import { useActiveGames } from "./hooks/useActiveGames";
import { useSystemAudio } from "./hooks/useSystemAudio";
import { useRemoteInfo } from "./hooks/useRemoteInfo";
import { usePower } from "./hooks/usePower";
import { useTimes } from "./hooks/useTimes";
import { useAutomationSettings } from "./hooks/useAutomationSettings";
import { resetWebSocketSession, useWebSocket } from "./hooks/useWebSocket";
import { useAppUpdate } from "./hooks/useAppUpdate";
import { useNotification } from "./hooks/useNotification";
import { useSheets } from "./hooks/useSheets";
import { useNativeIntegration } from "./hooks/useNativeIntegration";
import { App as CapApp } from "@capacitor/app";

import StationHeader from "./components/shell/StationHeader";
import TabBar from "./components/shell/TabBar";
import PcPanel from "./components/home/PcPanel";
import QuickActions from "./components/home/QuickActions";
import AppSidebar from "./components/layout/AppSidebar";
import PowerSheet from "./components/layout/PowerSheet";
import InputsSheet from "./components/layout/InputsSheet";
import ShutdownBanner from "./components/layout/ShutdownBanner";
import UpdateSheet from "./components/layout/UpdateSheet";
import SphericalNotification from "./components/notifications/SphericalNotification";
import AuthModal from "./components/auth/AuthModal";
import LoginScreen from "./components/auth/LoginScreen";
import HostSelectorScreen from "./components/auth/HostSelectorScreen";
import SideMenuDrawer from "./components/layout/SideMenuDrawer";
import Sheet from "./components/ui/Sheet";
import RemoteTypeCard from "./components/remote/RemoteTypeCard";
import FileTransferCard from "./components/remote/FileTransferCard";

import LibraryPage from "./pages/LibraryPage";

import RemotePage from "./pages/RemotePage";

// Páginas secundárias carregadas sob demanda (reduz o bundle inicial do APK/PWA)
const StatsPage = lazy(() => import("./pages/StatsPage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));

import {
  API_BASE,
  hasAuthToken,
  hasServerHost,
  isNativeApp,
  onServerConfigChange,
  onUnauthorized,
  systemApi,
} from "./api";
import { getDeviceName } from "./lib/deviceIdentity";
import { formatPlayTimeDetailed } from "./lib/format";
import { haptic } from "./lib/haptics";
import { clearActiveHostRuntimeState, getActiveLinkedHost, getProfileKey } from "./lib/linkedHosts";
import {
  clearOAuthReturnIntent,
  consumeOAuthReturnIntent,
  getCloudSession,
  getGoogleIdentity,
  parseOAuthCallbackParams,
  refreshCloudUser,
  signOutCloud,
  supabase,
  syncSteamLibrary,
} from "./lib/supabaseCloud";

function SyncRemoteApp({ cloudSession, onRefreshCloudSession, onSwitchHost, onLogout }) {
  const toast = useToast();
  const { page, settingsTab, navigate } = useRoute();
  const [apiBase, setApiBase] = useState(() => API_BASE);
  const sheets = useSheets();

  // Altura dinâmica da barra inferior mobile (para padding-bottom exato sem vazamento)
  const [dockHeight, setDockHeight] = useState(0);
  // Trava viewport na altura útil quando o Touchpad Virtual está ativo (Zero Scroll)
  const [touchpadLocked, setTouchpadLocked] = useState(() => page === "remote");

  // Garante desbloqueio da viewport ao sair da página Controle
  useEffect(() => {
    if (page !== "remote" && touchpadLocked) {
      setTouchpadLocked(false);
    }
  }, [page, touchpadLocked]);

  // 0. Autenticação Bearer Token & Pareamento de IP Host (APK Android / Web)
  const [authModal, setAuthModal] = useState(() => {
    const needsSetup = !hasAuthToken() || (isNativeApp() && !hasServerHost());
    return {
      open: needsSetup,
      reason: !hasServerHost() && isNativeApp() ? "connection" : needsSetup ? "missing_token" : "",
      voluntary: false,
    };
  });

  useEffect(() => {
    return onUnauthorized(({ reason }) => {
      setAuthModal({ open: true, reason: reason || "http_401", voluntary: false });
    });
  }, []);

  useEffect(() => {
    return onServerConfigChange((cfg) => {
      setApiBase(cfg.apiBase);
    });
  }, []);

  // 1. Notificação Rica Esférica (v1.2.0)
  const {
    notification,
    isLeaving: notificationLeaving,
    show: showNotification,
    dismiss: dismissNotification,
  } = useNotification();

  // 2. Gerenciador de Biblioteca de Jogos
  const library = useGameLibrary({ toast });

  // 3. Status do PC & Wake-on-LAN
  const profileKey = getProfileKey(cloudSession);
  const pcStatus = usePcStatus({
    profileKey,
    toast,
    onOnline: ({ recovered }) => {
      if (recovered) {
        library.load();
        toast.show("Conexão com o PC restabelecida", "success");
      }
    },
    onMissingWolMac: () => {
      setAuthModal({ open: true, reason: "wol_mac", voluntary: true });
    },
  });

  // 4. Configurações de automação
  const autoSettings = useAutomationSettings({ enabled: pcStatus.online });

  // Nome deste celular na lista de aparelhos do PC: reenvia a cada conexão (reflete renomeação
  // feita no Android). O PC só grava se mudou; PCs antigos sem a rota ignoram silenciosamente.
  useEffect(() => {
    if (!pcStatus.online) return undefined;
    let cancelled = false;
    getDeviceName()
      .then((name) => (cancelled ? null : systemApi.reportDeviceName(name)))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [pcStatus.online]);

  // 5. Jogos em Execução
  const activeGamesManager = useActiveGames({
    enabled: pcStatus.online,
    toast,
    onStarted: (game) => {
      showNotification({
        kind: "started",
        name: game.name,
        cover: game.cover,
        detail: formatPlayTimeDetailed(game.playTime) || "Primeira vez",
      });
      library.load();
    },
    onEnded: (game, sessionSec) => {
      showNotification({
        kind: "ended",
        name: game.name,
        cover: game.cover,
        detail: formatPlayTimeDetailed(sessionSec),
      });
      library.load();
    },
    onChanged: () => {
      library.load();
    },
  });

  // 6. Áudio & Volume
  const audio = useSystemAudio({
    enabled: pcStatus.online,
    toast,
  });

  // 8. Energia do PC
  const power = usePower({ toast, enabled: pcStatus.online });

  // 7. Informações remotas (CPU, RAM, tela) — ativas na tela Início e na tela de Controle
  const remoteInfo = useRemoteInfo({
    enabled: pcStatus.online && (page === "remote" || page === "library"),
    toast,
  });

  // 8.1 Atualização Automática do APK Android
  const appUpdate = useAppUpdate({
    pcOnline: pcStatus.online,
    authModalOpen: authModal.open,
    toast,
  });

  // 9. Tempos & Sincronização
  const times = useTimes({
    toast,
    onGamesChanged: library.load,
  });

  // 11. Eventos em tempo real de Backup Automático de Saves (Supabase Storage)
  const { subscribe: subscribeWs } = useWebSocket();
  const libraryRef = useRef(library);
  libraryRef.current = library;
  const toastRef = useRef(toast);
  toastRef.current = toast;

  useEffect(() => {
    return subscribeWs(
      "SAVE_BACKUP_EVENT",
      (payload) => {
        if (payload?.status === "completed") {
          if (payload.source === "auto") {
            toastRef.current?.show(`☁️ Save de "${payload.gameName}" salvo na Cloud!`, "success");
          }
          libraryRef.current?.load();
        }
      },
      { replayLast: false }
    );
  }, [subscribeWs]);

  // Celular de outra conta: acesso liberado só depois da aprovação no PC
  const lastPendingToastRef = useRef(0);
  useEffect(() => {
    const offPending = subscribeWs(
      "AUTH_PENDING",
      () => {
        const now = Date.now();
        if (now - lastPendingToastRef.current < 30000) return;
        lastPendingToastRef.current = now;
        toastRef.current?.show("Aguardando aprovação no PC", "info");
      },
      { replayLast: false }
    );
    const offApproved = subscribeWs(
      "AUTH_APPROVED",
      () => {
        lastPendingToastRef.current = 0;
        toastRef.current?.show("Acesso liberado pelo PC", "success");
        libraryRef.current?.load();
      },
      { replayLast: false }
    );
    return () => {
      offPending?.();
      offApproved?.();
    };
  }, [subscribeWs]);

  // Fechamento suave de jogo em foco via Alt+F4
  const handleSoftCloseGame = useCallback(
    (game) => {
      activeGamesManager.close({
        force: false,
        target: game ? { id: game.id, exeName: game.resolvedExe } : {},
      });
    },
    [activeGamesManager]
  );

  // Carrega a biblioteca na montagem se já houver host e token configurados
  useEffect(() => {
    if (hasAuthToken() && hasServerHost()) {
      library.load();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Integração nativa Android (Capacitor): barra de status e botão Voltar
  useNativeIntegration({ page, navigate });

  const openConnectionModal = useCallback(() => {
    haptic.tap();
    setAuthModal({ open: true, reason: "connection", voluntary: true });
  }, []);

  const { open: openSheet, close: closeSheet } = sheets;
  const openPowerModal = useCallback(() => openSheet("power"), [openSheet]);
  const openInputsModal = useCallback(() => openSheet("inputs"), [openSheet]);

  const handleNavigate = useCallback(
    (nextPage, tabOrOptions) => {
      navigate(nextPage, tabOrOptions);
    },
    [navigate]
  );

  const activeHostName = getActiveLinkedHost(profileKey)?.hostname || "";

  const pcStatusRef = useRef(pcStatus);
  pcStatusRef.current = pcStatus;

  const handleAuthenticated = useCallback((result) => {
    setAuthModal({ open: false, reason: "", voluntary: false });
    toastRef.current?.show(
      result?.offlineSaved
        ? "Conexão salva! O app conectará assim que o PC responder."
        : "Dispositivo conectado e autenticado!",
      "success"
    );
    if (hasServerHost()) {
      libraryRef.current?.load();
      pcStatusRef.current?.recheck();
    }
  }, []);

  const canDismissAuthModal =
    authModal.voluntary && hasAuthToken() && (!isNativeApp() || hasServerHost());

  const isViewportLocked = page === "remote" && touchpadLocked;
  const layoutStyle = dockHeight > 0 ? { "--dock-measured": `${dockHeight}px` } : undefined;

  return (
    <div
      className={`app-layout${isViewportLocked ? " is-viewport-locked" : ""}`}
      style={layoutStyle}
    >
      {/* Modal de Pareamento de Host e Autenticação por Bearer Token */}
      {authModal.open && (
        <AuthModal
          open={authModal.open}
          reason={authModal.reason}
          canDismiss={canDismissAuthModal}
          onClose={() => setAuthModal({ open: false, reason: "", voluntary: false })}
          onSwitchHost={() => {
            setAuthModal({ open: false, reason: "", voluntary: false });
            onSwitchHost?.();
          }}
          onAuthenticated={handleAuthenticated}
        />
      )}

      {/* Notificação de início/término de jogo */}
      <SphericalNotification
        notification={notification}
        isLeaving={notificationLeaving}
        onDismiss={dismissNotification}
      />

      {/* Sidebar Fixa à Esquerda (Desktop lg: >= 1024px) */}
      <AppSidebar
        page={page}
        onNavigate={handleNavigate}
        pc={pcStatus}
        audio={audio}
        hasRunningGame={activeGamesManager.activeGames.length > 0}
        onRefresh={library.rescan}
        refreshing={library.refreshing}
        onOpenConnection={openConnectionModal}
        onOpenPower={openPowerModal}
        onOpenInputs={openInputsModal}
        appUpdate={appUpdate}
      />

      <div className="app-content-shell">
        {/* Alerta flutuante se houver desligamento agendado */}
        {power.shutdownScheduled && (
          <ShutdownBanner
            schedule={power.schedule}
            remainingSec={power.remainingSec}
            onCancel={() => power.run("cancel")}
            busy={power.busy}
          />
        )}

        {/* Cabeçalho mobile: marca, PC conectado (abre Tela, áudio e conexão) e menu */}
        <StationHeader
          pc={pcStatus}
          hostName={activeHostName}
          onOpenMenu={() => openSheet("sideMenu")}
          onOpenConnection={openInputsModal}
        />

        {/* Conteúdo da Página Ativa */}
        <main className="app-main">
          {(page === "library" || page === "games") && (
            <LibraryPage
              key={page}
              view={page === "library" ? "home" : "games"}
              library={library}
              activeGamesManager={activeGamesManager}
              pcStatus={pcStatus}
              topPanel={
                <PcPanel
                  pc={pcStatus}
                  audio={audio}
                  remoteInfo={remoteInfo}
                  hostName={activeHostName}
                  onOpenPower={openPowerModal}
                  onOpenOutputs={openInputsModal}
                  onOpenKeyboard={() => openSheet("keyboard")}
                />
              }
              actionsPanel={
                <QuickActions
                  pcOnline={pcStatus.online}
                  onOpenControl={() => handleNavigate("remote")}
                  onOpenGames={() => handleNavigate("games")}
                  onOpenFiles={() => openSheet("files")}
                  onOpenStats={() => handleNavigate("stats")}
                  onOpenCloud={() => handleNavigate("settings", { tab: "account" })}
                  onOpenPairing={openConnectionModal}
                />
              }
              onOpenStats={() => handleNavigate("stats")}
              onOpenSupabaseSettings={() => handleNavigate("settings", { tab: "account" })}
              onSoftClose={handleSoftCloseGame}
            />
          )}

          <Suspense fallback={<div className="page-loading" role="status" aria-label="Carregando página" />}>
          {page === "remote" && (
            <RemotePage
              audio={audio}
              remoteInfo={remoteInfo}
              onCloseGameSoft={() => handleSoftCloseGame(activeGamesManager.activeGames[0])}
              onOpenPower={openPowerModal}
              pcOnline={pcStatus.online}
              onTouchpadModeChange={setTouchpadLocked}
            />
          )}

          {page === "stats" && (
            <StatsPage
              times={times}
              games={library.games}
              activeSession={activeGamesManager.activeGames[0]}
              onOpenGame={(_game) => {
                navigate("library");
              }}
            />
          )}

          {page === "settings" && (
            <SettingsPage
              api={apiBase}
              onBack={() => handleNavigate("library")}
              showToast={toast.show}
              triggerHaptic={haptic}
              initialTab={settingsTab}
              cloudSession={cloudSession}
              onRefreshCloudSession={onRefreshCloudSession}
              onReloadGames={() => library.load()}
              onAutomationSaved={autoSettings.applySaved}
              onOpenConnection={openConnectionModal}
              appUpdate={appUpdate}
            />
          )}
          </Suspense>
        </main>
      </div>

      {/* Barra de abas inferior (mobile) */}
      <TabBar
        page={page}
        onNavigate={handleNavigate}
        hasRunningGame={activeGamesManager.activeGames.length > 0}
        onHeightChange={setDockHeight}
      />

      {/* Modal de Energia com confirmação (WoL / Suspender / Sleep / Reiniciar / Desligar) */}
      <PowerSheet
        open={sheets.power}
        onClose={() => closeSheet("power")}
        pc={pcStatus}
        shutdownScheduled={power.shutdownScheduled}
        schedule={power.schedule}
        remainingSec={power.remainingSec}
        timerSec={autoSettings.shutdownTimerSec}
        busy={power.busy}
        onRun={power.run}
        onOpenConnection={openConnectionModal}
      />

      {/* Tela, áudio e conexão do PC */}
      <InputsSheet
        open={sheets.inputs}
        onClose={() => closeSheet("inputs")}
        pc={pcStatus}
        remoteInfo={remoteInfo}
        audio={audio}
        onOpenConnection={openConnectionModal}
        onRefreshLibrary={library.rescan}
        refreshing={library.refreshing}
        appUpdate={appUpdate}
      />

      {/* Teclado rápido (painel do PC) */}
      <Sheet
        open={sheets.keyboard}
        onClose={() => closeSheet("keyboard")}
        title="Digitar no Computador"
        subtitle="Envie texto ou acione teclas rápidas"
      >
        <RemoteTypeCard pcOnline={pcStatus.online} autoFocus />
      </Sheet>

      {/* Envio de arquivos (atalho da tela Início) */}
      <Sheet
        open={sheets.files}
        onClose={() => closeSheet("files")}
        title="Enviar arquivos para o PC"
        subtitle="Selecione um ou vários arquivos do celular"
      >
        <FileTransferCard pcOnline={pcStatus.online} />
      </Sheet>

      {/* Modal de Atualização Automática do APK */}
      {appUpdate.selfUpdateEnabled && <UpdateSheet appUpdate={appUpdate} />}

      <SideMenuDrawer
        open={sheets.sideMenu}
        onClose={() => closeSheet("sideMenu")}
        session={cloudSession}
        activePage={page}
        activeSettingsTab={settingsTab || "account"}
        hasSelectedHost
        onNavigate={handleNavigate}
        onSwitchHost={onSwitchHost}
        onLogout={onLogout}
      />
    </div>
  );
}

function OAuthFeedbackBridge({ feedback, onConsumed }) {
  const toast = useToast();

  useEffect(() => {
    if (!feedback?.message) return;
    toast.show(feedback.message, feedback.type || "info");
    onConsumed?.();
  }, [feedback, onConsumed, toast]);

  return null;
}

export default function App() {
  const [cloudReady, setCloudReady] = useState(!supabase);
  const [cloudSession, setCloudSession] = useState(null);
  const [hostSelected, setHostSelected] = useState(false);
  const [selectorMenuOpen, setSelectorMenuOpen] = useState(false);
  const [oauthFeedback, setOauthFeedback] = useState(null);
  const [localBypass, setLocalBypass] = useState(() => {
    try {
      return window.localStorage.getItem("gl_local_mode_bypass") === "1";
    } catch {
      return false;
    }
  });

  const clearOAuthFeedback = useCallback(() => {
    setOauthFeedback(null);
  }, []);

  const refreshCloudSession = useCallback(async () => {
    if (!supabase) return null;
    try {
      const [session, freshUser] = await Promise.all([getCloudSession(), refreshCloudUser()]);
      if (session && freshUser) {
        const merged = { ...session, user: freshUser };
        setCloudSession(merged);
        return merged;
      }
      setCloudSession(session || null);
      return session || null;
    } catch {
      return null;
    }
  }, []);

  const finalizeOAuthIntent = useCallback(
    async ({ errorMessage, sessionOverride } = {}) => {
      const intent = consumeOAuthReturnIntent();

      if (errorMessage) {
        if (intent?.keepHost && hasServerHost()) {
          window.location.hash = `#settings?tab=${intent.returnTab || "account"}`;
          setHostSelected(true);
        }
        setOauthFeedback({
          type: "error",
          message: errorMessage,
          key: Date.now(),
        });
        return;
      }

      if (!intent) return;

      const freshUser = (await refreshCloudUser()) || sessionOverride?.user || null;
      const baseSession = sessionOverride || (await getCloudSession());
      if (baseSession) {
        setCloudSession(freshUser ? { ...baseSession, user: freshUser } : baseSession);
      }

      if (intent.keepHost && hasServerHost()) {
        window.location.hash = `#settings?tab=${intent.returnTab || "account"}`;
        setHostSelected(true);
      }

      if (intent.action === "link_google") {
        if (getGoogleIdentity(freshUser)) {
          setOauthFeedback({
            type: "success",
            message: "Conta Google vinculada com sucesso!",
            key: Date.now(),
          });
        } else {
          setOauthFeedback({
            type: "warning",
            message:
              "Retorno do Google concluído, mas a vinculação não foi confirmada. Verifique se 'Enable Manual Linking' está ativado no Supabase.",
            key: Date.now(),
          });
        }
      } else if (intent.action === "signin_google") {
        if (baseSession) {
          setOauthFeedback({
            type: "success",
            message: "Conta Google conectada com sucesso!",
            key: Date.now(),
          });
        }
      } else if (intent.action === "link_steam") {
        // Importação imediata da biblioteca Steam vinculada ao user_id no Supabase
        try {
          const syncRes = await syncSteamLibrary();
          if (syncRes?.isPrivateProfile) {
            setOauthFeedback({
              type: "warning",
              message:
                syncRes.message ||
                "Conta Steam vinculada! Para importar seus jogos automaticamente, deixe 'Detalhes dos jogos' como Público nas Configurações de Privacidade da Steam.",
              key: Date.now(),
            });
          } else {
            const count = Number(syncRes?.importedCount) || 0;
            setOauthFeedback({
              type: "success",
              message:
                count > 0
                  ? `Conta Steam vinculada! ${count} jogos importados para o seu perfil.`
                  : "Conta Steam vinculada e perfil sincronizado com sucesso!",
              key: Date.now(),
            });
          }
        } catch {
          setOauthFeedback({
            type: "success",
            message:
              "Conta Steam vinculada com sucesso! Você pode sincronizar sua biblioteca na aba Steam.",
            key: Date.now(),
          });
        }
      }
    },
    []
  );

  const handleLogout = useCallback(async () => {
    try {
      await signOutCloud();
    } catch {}
    try {
      window.localStorage.removeItem("gl_local_mode_bypass");
    } catch {}
    clearOAuthReturnIntent();
    resetWebSocketSession();
    clearActiveHostRuntimeState();
    setCloudSession(null);
    setLocalBypass(false);
    setHostSelected(false);
    setSelectorMenuOpen(false);
  }, []);

  // Isolamento estrito por usuário: se o user_id autenticado mudar, limpa estado ativo de host/token/WS
  const activeUserIdRef = useRef(null);
  useEffect(() => {
    const nextUserId = cloudSession?.user?.id || null;
    if (activeUserIdRef.current && nextUserId && activeUserIdRef.current !== nextUserId) {
      resetWebSocketSession();
      clearActiveHostRuntimeState();
      setHostSelected(false);
    }
    activeUserIdRef.current = nextUserId;
  }, [cloudSession?.user?.id]);

  useEffect(() => {
    if (!supabase) return undefined;
    let active = true;

    async function bootstrapAuth() {
      const urlParams = parseOAuthCallbackParams(window.location.href);

      try {
        // Se houve retorno OAuth com erro na URL (?error=... ou #error=...), limpa URL e exibe erro
        if (urlParams.errorMessage) {
          window.history.replaceState(null, "", window.location.pathname);
          if (active) {
            await finalizeOAuthIntent({ errorMessage: urlParams.errorMessage });
          }
        } else if (urlParams.code) {
          // Troca código PKCE por sessão (caso o Supabase retorne ?code=... no callback)
          const { data, error } = await supabase.auth.exchangeCodeForSession(urlParams.code);
          window.history.replaceState(null, "", window.location.pathname);
          if (error && active) {
            await finalizeOAuthIntent({ errorMessage: error.message });
          } else if (active) {
            const session = data?.session || (await getCloudSession());
            setCloudSession(session);
            await finalizeOAuthIntent({ sessionOverride: session });
          }
        } else {
          const session = await getCloudSession();
          const freshUser = session ? await refreshCloudUser() : null;
          const mergedSession =
            session && freshUser ? { ...session, user: freshUser } : session;
          if (active) {
            setCloudSession(mergedSession);
            if (urlParams.access_token || urlParams.refresh_token) {
              window.history.replaceState(null, "", window.location.pathname);
            }
            await finalizeOAuthIntent({ sessionOverride: mergedSession });
          }
        }
      } catch (err) {
        if (active) {
          await finalizeOAuthIntent({
            errorMessage: err?.message || "Erro ao processar retorno da autenticação.",
          });
        }
      } finally {
        if (active) setCloudReady(true);
      }
    }

    bootstrapAuth();

    const { data: sub } = supabase.auth.onAuthStateChange(async (event, nextSession) => {
      if (!active) return;
      if (nextSession && (event === "SIGNED_IN" || event === "USER_UPDATED")) {
        const freshUser = await refreshCloudUser();
        if (active) {
          setCloudSession(freshUser ? { ...nextSession, user: freshUser } : nextSession);
        }
      } else {
        setCloudSession(nextSession || null);
      }
    });

    // Captura retorno OAuth/Steam via Deep Link no Android (com.gamelauncher.remote://auth/callback...)
    let urlListenerPromise = null;
    if (isNativeApp()) {
      urlListenerPromise = CapApp.addListener("appUrlOpen", async ({ url }) => {
        if (!url || !url.includes("auth/callback")) return;
        const params = parseOAuthCallbackParams(url);

        if (params.errorMessage) {
          await finalizeOAuthIntent({ errorMessage: params.errorMessage });
          return;
        }

        try {
          let nextSession = null;
          if (params.code) {
            const { data, error } = await supabase.auth.exchangeCodeForSession(params.code);
            if (error) throw error;
            nextSession = data?.session || null;
          } else if (params.access_token && params.refresh_token) {
            const { data, error } = await supabase.auth.setSession({
              access_token: params.access_token,
              refresh_token: params.refresh_token,
            });
            if (error) throw error;
            nextSession = data?.session || null;
          }
          await finalizeOAuthIntent({ sessionOverride: nextSession });
        } catch (err) {
          await finalizeOAuthIntent({
            errorMessage: err?.message || "Erro ao concluir retorno do login no aplicativo.",
          });
        }
      });
    }

    return () => {
      active = false;
      sub?.subscription?.unsubscribe();
      urlListenerPromise?.then((h) => h?.remove?.()).catch(() => {});
    };
  }, [finalizeOAuthIntent]);

  if (!cloudReady) {
    return null;
  }

  if (!cloudSession && !localBypass) {
    return (
      <ToastProvider>
        <OAuthFeedbackBridge feedback={oauthFeedback} onConsumed={clearOAuthFeedback} />
        <LoginScreen
          onSkipLocal={() => {
            try {
              window.localStorage.setItem("gl_local_mode_bypass", "1");
            } catch {}
            setLocalBypass(true);
          }}
        />
      </ToastProvider>
    );
  }

  if (!hostSelected) {
    return (
      <ToastProvider>
        <OAuthFeedbackBridge feedback={oauthFeedback} onConsumed={clearOAuthFeedback} />
        <HostSelectorScreen
          session={cloudSession}
          onSelectHost={() => setHostSelected(true)}
          onOpenMenu={() => setSelectorMenuOpen(true)}
          onLogout={handleLogout}
        />
        <SideMenuDrawer
          open={selectorMenuOpen}
          onClose={() => setSelectorMenuOpen(false)}
          session={cloudSession}
          activePage=""
          hasSelectedHost={false}
          onNavigate={(nextPage, tabOrOptions) => {
            if (nextPage === "settings") {
              const tab =
                typeof tabOrOptions === "string"
                  ? tabOrOptions
                  : tabOrOptions?.tab || "account";
              window.location.hash = `#settings?tab=${tab}`;
              setHostSelected(true);
            }
          }}
          onSwitchHost={() => setSelectorMenuOpen(false)}
          onLogout={handleLogout}
        />
      </ToastProvider>
    );
  }

  return (
    <ToastProvider>
      <OAuthFeedbackBridge feedback={oauthFeedback} onConsumed={clearOAuthFeedback} />
      <SyncRemoteApp
        cloudSession={cloudSession}
        onRefreshCloudSession={refreshCloudSession}
        onSwitchHost={() => setHostSelected(false)}
        onLogout={handleLogout}
      />
    </ToastProvider>
  );
}
