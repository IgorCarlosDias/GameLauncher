import React, { useState, useCallback, useRef, useEffect } from "react";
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
import { useWebSocket } from "./hooks/useWebSocket";
import { useAppUpdate } from "./hooks/useAppUpdate";

import AppHeader from "./components/layout/AppHeader";
import AppSidebar from "./components/layout/AppSidebar";
import BottomDock from "./components/layout/BottomDock";
import PowerSheet from "./components/layout/PowerSheet";
import InputsSheet from "./components/layout/InputsSheet";
import MultitaskSheet from "./components/layout/MultitaskSheet";
import RemoteHubCarousel from "./components/layout/RemoteHubCarousel";
import ShutdownBanner from "./components/layout/ShutdownBanner";
import UpdateSheet from "./components/layout/UpdateSheet";
import SphericalNotification from "./components/notifications/SphericalNotification";
import AuthModal from "./components/auth/AuthModal";
import Sheet from "./components/ui/Sheet";
import RemoteTypeCard from "./components/remote/RemoteTypeCard";
import RemoteDrawer from "./components/remote/RemoteDrawer";

import LibraryPage from "./pages/LibraryPage";
import RemotePage from "./pages/RemotePage";
import StatsPage from "./pages/StatsPage";
import SettingsPage from "./pages/SettingsPage";
import AchievementsModal from "./components/AchievementsModal";

import { App as CapApp } from "@capacitor/app";
import { StatusBar, Style as StatusBarStyle } from "@capacitor/status-bar";
import { consumeTopEscapeHandler } from "./hooks/useEscapeKey";
import {
  API_BASE,
  hasAuthToken,
  hasServerHost,
  isNativeApp,
  onServerConfigChange,
  onUnauthorized,
  systemApi,
} from "./api";
import { formatPlayTimeDetailed } from "./lib/format";
import { haptic } from "./lib/haptics";

function GameLauncherApp() {
  const toast = useToast();
  const { page, settingsTab, navigate } = useRoute();
  const [apiBase, setApiBase] = useState(() => API_BASE);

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
  const [notification, setNotification] = useState(null);
  const [notificationLeaving, setNotificationLeaving] = useState(false);
  const notifLeaveTimerRef = useRef(null);

  const showNotification = useCallback((data) => {
    if (notifLeaveTimerRef.current) clearTimeout(notifLeaveTimerRef.current);
    setNotificationLeaving(false);
    setNotification({ ...data, key: Date.now() });
  }, []);

  const dismissNotification = useCallback(() => {
    if (notifLeaveTimerRef.current) clearTimeout(notifLeaveTimerRef.current);
    setNotificationLeaving(true);
    notifLeaveTimerRef.current = setTimeout(() => {
      setNotification(null);
      setNotificationLeaving(false);
    }, 450);
  }, []);

  useEffect(() => {
    if (!notification) return undefined;
    const timer = setTimeout(() => {
      dismissNotification();
    }, 5400);
    return () => clearTimeout(timer);
  }, [notification, dismissNotification]);

  // 2. Gerenciador de Biblioteca de Jogos
  const library = useGameLibrary({ toast });

  // 3. Status do PC & Wake-on-LAN
  const pcStatus = usePcStatus({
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

  // 8. Energia, Entradas, Multitarefa, Drawer Deslizante do Touchpad e Carrossel Superior LG
  const power = usePower({ toast, enabled: pcStatus.online });
  const [powerSheetOpen, setPowerSheetOpen] = useState(false);
  const [inputsSheetOpen, setInputsSheetOpen] = useState(false);
  const [multitaskSheetOpen, setMultitaskSheetOpen] = useState(false);
  const [quickKeyboardOpen, setQuickKeyboardOpen] = useState(false);
  const [hubSlide, setHubSlide] = useState(0);
  const [remoteDrawerState, setRemoteDrawerState] = useState("collapsed"); // 'collapsed' | 'compact' | 'expanded'
  const [drawerPullOffset, setDrawerPullOffset] = useState(null);

  // 7. Informações remotas (CPU, RAM, Display — ativas no Hub, Controle ou quando Drawer está aberto)
  const remoteInfo = useRemoteInfo({
    enabled: pcStatus.online && (page === "remote" || page === "library" || remoteDrawerState !== "collapsed"),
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

  // 10. Modal de Conquistas Steam
  const [achievementsGame, setAchievementsGame] = useState(null);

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
            toastRef.current?.show(`☁️ Save de "${payload.gameName}" salvo na nuvem!`, "success");
          }
          libraryRef.current?.load();
        }
      },
      { replayLast: false }
    );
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

  // Integração nativa Android (Capacitor): barra de status escura e botão físico Voltar
  const achievementsRef = useRef(achievementsGame);
  const pageRef = useRef(page);

  useEffect(() => {
    achievementsRef.current = achievementsGame;
    pageRef.current = page;
  }, [achievementsGame, page]);

  useEffect(() => {
    if (!isNativeApp()) return undefined;

    StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
    StatusBar.setBackgroundColor({ color: "#111214" }).catch(() => {});
    StatusBar.setStyle({ style: StatusBarStyle.Dark }).catch(() => {});

    let listenerHandle = null;
    let cancelled = false;

    CapApp.addListener("backButton", () => {
      if (consumeTopEscapeHandler()) return;
      if (achievementsRef.current) {
        setAchievementsGame(null);
        return;
      }
      if (pageRef.current !== "library") {
        navigate("library");
        return;
      }
      CapApp.minimizeApp().catch(() => {
        CapApp.exitApp();
      });
    })
      .then((handle) => {
        if (cancelled) {
          handle.remove();
        } else {
          listenerHandle = handle;
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      listenerHandle?.remove();
    };
  }, [navigate]);

  const openConnectionModal = useCallback(() => {
    haptic.tap();
    setAuthModal({ open: true, reason: "connection", voluntary: true });
  }, []);

  const openPowerModal = useCallback(() => {
    setPowerSheetOpen(true);
  }, []);

  const openInputsModal = useCallback(() => {
    setInputsSheetOpen(true);
  }, []);

  const openSettingsToggle = useCallback(() => {
    setRemoteDrawerState("collapsed");
    if (page === "settings") {
      navigate("library");
    } else {
      navigate("settings");
    }
  }, [page, navigate]);

  const openRemoteDrawer = useCallback((target = "expanded") => {
    setDrawerPullOffset(null);
    setRemoteDrawerState(target);
  }, []);

  const handleDockPullMove = useCallback((pullPx) => {
    setDrawerPullOffset(pullPx);
  }, []);

  const handleDockPullEnd = useCallback((nextState) => {
    setDrawerPullOffset(null);
    setRemoteDrawerState(nextState);
  }, []);

  const handleBottomHome = useCallback(() => {
    setRemoteDrawerState("collapsed");
    if (page !== "library") {
      navigate("library");
    }
    setHubSlide(0);
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [page, navigate]);

  const handleBottomBack = useCallback(async () => {
    if (consumeTopEscapeHandler()) return;
    if (remoteDrawerState !== "collapsed") {
      setRemoteDrawerState("collapsed");
      return;
    }
    if (achievementsGame) {
      setAchievementsGame(null);
      return;
    }
    if (page !== "library") {
      navigate("library");
      return;
    }
    if (hubSlide > 0) {
      setHubSlide(0);
      return;
    }
    if (pcStatus.online) {
      try {
        await systemApi.key("escape");
        toast.show("Voltar (Esc) enviado ao PC", "info");
      } catch {
        toast.show("Não foi possível enviar Esc ao PC", "error");
      }
    } else {
      toast.show("Você já está na tela inicial", "info");
    }
  }, [remoteDrawerState, achievementsGame, page, navigate, hubSlide, pcStatus.online, toast]);

  const handleAuthenticated = useCallback(
    (result) => {
      setAuthModal({ open: false, reason: "", voluntary: false });
      toast.show(
        result?.offlineSaved
          ? "Conexão salva! O app conectará assim que o PC responder."
          : "Dispositivo conectado e autenticado!",
        "success"
      );
      if (hasServerHost()) {
        library.load();
        pcStatus.recheck();
      }
    },
    [library, pcStatus, toast]
  );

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
        onNavigate={navigate}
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

        {/* Header Mobile Estilo Controle LG (Energia · Entradas · Configurações) */}
        <AppHeader
          pc={pcStatus}
          page={page}
          onOpenPower={openPowerModal}
          onOpenInputs={openInputsModal}
          onOpenSettings={openSettingsToggle}
          appUpdate={appUpdate}
        />

        {/* Conteúdo da Página Ativa */}
        <main className="app-main">
          {page === "library" && (
            <LibraryPage
              library={library}
              activeGamesManager={activeGamesManager}
              pcStatus={pcStatus}
              topPanel={
                <RemoteHubCarousel
                  activeSlide={hubSlide}
                  onSlideChange={setHubSlide}
                  pc={pcStatus}
                  audio={audio}
                  remoteInfo={remoteInfo}
                  appUpdate={appUpdate}
                  onOpenMapping={() => openRemoteDrawer("expanded")}
                  onOpenCloudNetwork={() => {
                    if (pcStatus.online) {
                      navigate("settings", { tab: "network" });
                    } else {
                      openConnectionModal();
                    }
                  }}
                  onOpenPerformance={() => navigate("stats")}
                  onOpenSecurity={openConnectionModal}
                  onOpenKeyboard={() => setQuickKeyboardOpen(true)}
                  onSoftCloseGame={() => handleSoftCloseGame(activeGamesManager.activeGames[0])}
                  toast={toast}
                />
              }
              onOpenAchievements={(game) => {
                haptic.tap();
                setAchievementsGame(game);
              }}
              onOpenStats={() => navigate("stats")}
              onOpenSupabaseSettings={() => navigate("settings", { tab: "supabase" })}
              onSoftClose={handleSoftCloseGame}
            />
          )}

          {page === "remote" && (
            <RemotePage
              audio={audio}
              remoteInfo={remoteInfo}
              onCloseGameSoft={() => handleSoftCloseGame(activeGamesManager.activeGames[0])}
              onOpenPower={openPowerModal}
              pcOnline={pcStatus.online}
              sensitivity={autoSettings.touchpadSensitivity}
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
              onBack={() => navigate("library")}
              showToast={toast.show}
              triggerHaptic={haptic}
              initialTab={settingsTab}
              onReloadGames={() => library.load()}
              onOpenConnection={openConnectionModal}
              appUpdate={appUpdate}
            />
          )}
        </main>
      </div>

      {/* Barra de Navegação Inferior Fixa Estilo LG com Pull-Up para o Touchpad */}
      <BottomDock
        page={page}
        hasRunningGame={activeGamesManager.activeGames.length > 0}
        drawerState={remoteDrawerState}
        onBack={handleBottomBack}
        onHome={handleBottomHome}
        onMultitask={() => setMultitaskSheetOpen(true)}
        onOpenRemote={() => openRemoteDrawer("expanded")}
        onPullMove={handleDockPullMove}
        onPullEnd={handleDockPullEnd}
        onHeightChange={setDockHeight}
      />

      {/* Drawer / Bottom-Sheet Deslizante do Touchpad Virtual & Controle LG */}
      <RemoteDrawer
        state={remoteDrawerState}
        externalPullOffset={drawerPullOffset}
        onStateChange={setRemoteDrawerState}
        pc={pcStatus}
        audio={audio}
        remoteInfo={remoteInfo}
        sensitivity={autoSettings.touchpadSensitivity}
        onCloseGameSoft={() => handleSoftCloseGame(activeGamesManager.activeGames[0])}
        onOpenPower={openPowerModal}
        onOpenInputs={openInputsModal}
        onOpenSettings={() => navigate("settings")}
        appUpdate={appUpdate}
      />

      {/* Modal de Energia com confirmação (WoL / Suspender / Sleep / Reiniciar / Desligar) */}
      <PowerSheet
        open={powerSheetOpen}
        onClose={() => setPowerSheetOpen(false)}
        pc={pcStatus}
        shutdownScheduled={power.shutdownScheduled}
        schedule={power.schedule}
        remainingSec={power.remainingSec}
        timerSec={autoSettings.shutdownTimerSec}
        busy={power.busy}
        onRun={power.run}
        onOpenConnection={openConnectionModal}
      />

      {/* Modal "Entradas" (Vídeo, Áudio e Conexão de Rede) */}
      <InputsSheet
        open={inputsSheetOpen}
        onClose={() => setInputsSheetOpen(false)}
        pc={pcStatus}
        remoteInfo={remoteInfo}
        audio={audio}
        onOpenConnection={openConnectionModal}
        onRefreshLibrary={library.rescan}
        refreshing={library.refreshing}
        appUpdate={appUpdate}
      />

      {/* Modal "Multitarefa" (Alt+Tab, Jogos Ativos, Volume e Telas do App) */}
      <MultitaskSheet
        open={multitaskSheetOpen}
        onClose={() => setMultitaskSheetOpen(false)}
        page={page}
        onNavigate={(target) => {
          if (target === "remote") {
            openRemoteDrawer("expanded");
          } else {
            setRemoteDrawerState("collapsed");
            navigate(target);
          }
        }}
        pc={pcStatus}
        audio={audio}
        activeGames={activeGamesManager.activeGames}
        onSoftCloseGame={handleSoftCloseGame}
        toast={toast}
      />

      {/* Teclado Rápido acionado pelo Carrossel de Mídia */}
      <Sheet
        open={quickKeyboardOpen}
        onClose={() => setQuickKeyboardOpen(false)}
        title="Digitar no Computador"
        subtitle="Envie texto ou acione teclas rápidas"
      >
        <RemoteTypeCard pcOnline={pcStatus.online} autoFocus />
      </Sheet>

      {/* Modal de Atualização Automática do APK */}
      <UpdateSheet appUpdate={appUpdate} />

      {/* Modal de Conquistas da Steam */}
      {achievementsGame && (
        <AchievementsModal
          game={achievementsGame}
          api={apiBase}
          onClose={() => setAchievementsGame(null)}
          onOpenSettings={(tab) => {
            setAchievementsGame(null);
            navigate("settings", { tab });
          }}
          onAchievementsUpdated={library.load}
          showToast={toast.show}
          triggerHaptic={haptic}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <GameLauncherApp />
    </ToastProvider>
  );
}
