import React, { useState, useEffect } from "react";
import axios from "axios";
import {
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  Download,
  Gamepad2,
  Globe,
  Loader2,
  RefreshCw,
  Save,
  Settings,
  Trash2,
  Trophy,
  User,
  Zap,
} from "lucide-react";
import { setApiToken } from "../api";
import {
  deleteCloudAccount,
  getGoogleIdentity,
  getUserProfile,
  isCloudAuthConfigured,
  linkGoogleAccount,
  linkSteamAccount,
  syncSteamLibrary,
} from "../lib/supabaseCloud";
import { syncLearnedWolConfig } from "../lib/wol";
import "../styles/settings-panel.css";

const SETTINGS_SECTIONS = [
  {
    id: "account",
    label: "Conta",
    title: "Conta & Privacidade",
    subtitle: "Gerencie seu perfil GameLauncher na nuvem, provedores vinculados e exclusão de dados.",
    Icon: User,
  },
  {
    id: "steam",
    label: "Steam",
    title: "Integração Steam",
    subtitle: "Vincule sua conta Steam para sincronizar perfil, biblioteca e conquistas automaticamente.",
    Icon: Gamepad2,
  },
  {
    id: "automation",
    label: "Automação",
    title: "Automação & Controle",
    subtitle: "Monitoramento de jogos, backups automáticos, transferências, controle e atualizações do app.",
    Icon: Zap,
  },
];

const VALID_SECTION_IDS = new Set(SETTINGS_SECTIONS.map((s) => s.id));

export default function SettingsPage({
  api,
  onBack,
  showToast,
  triggerHaptic,
  initialTab = "account",
  cloudSession = null,
  onRefreshCloudSession,
  onReloadGames,
  onOpenConnection,
  appUpdate,
}) {
  const [activeTab, setActiveTab] = useState(() =>
    VALID_SECTION_IDS.has(initialTab) ? initialTab : "account"
  );

  useEffect(() => {
    if (VALID_SECTION_IDS.has(initialTab)) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [cloudProfile, setCloudProfile] = useState(null);
  const [linkingGoogle, setLinkingGoogle] = useState(false);
  const [linkingSteam, setLinkingSteam] = useState(false);
  const [googleFeedback, setGoogleFeedback] = useState(null);
  const [steamSyncNotice, setSteamSyncNotice] = useState(null);
  const [syncingSteamProfile, setSyncingSteamProfile] = useState(false);
  const [syncingAllAchievements, setSyncingAllAchievements] = useState(false);

  const [form, setForm] = useState({
    serverIp: "",
    targetMac: "",
    port: 3060,
    frontendPort: 8060,
    gameFolder: "",
    steamApiKey: "",
    steamUserId: "",
    steamGridDbKey: "",
    supabaseUrl: "",
    supabaseKey: "",
    supabaseEmail: "",
    supabasePassword: "",
    apiToken: "",
    autoDetectGames: true,
    monitorIntervalSec: 8,
    shutdownTimerSec: 30,
    defaultCloseMode: "force",
    touchpadSensitivity: 2.1,
    volumeStep: 3,
    autoBackupSaves: true,
    maxSaveBackupsPerGame: 5,
    uploadFolder: "",
  });

  function fireHaptic(ms = 20) {
    if (typeof triggerHaptic === "function") {
      triggerHaptic(ms);
    } else if (triggerHaptic?.tap) {
      triggerHaptic.tap();
    }
  }

  const googleIdentity = getGoogleIdentity(cloudSession?.user);
  const linkedSteamId =
    cloudProfile?.steam_id64 || cloudSession?.user?.user_metadata?.steam_id64 || "";
  const activeDisplayName =
    cloudProfile?.display_name ||
    cloudSession?.user?.user_metadata?.full_name ||
    cloudSession?.user?.user_metadata?.name ||
    googleIdentity?.name ||
    cloudSession?.user?.email?.split("@")[0] ||
    "Usuário GameLauncher";

  useEffect(() => {
    if (!isCloudAuthConfigured) return undefined;
    let active = true;
    getUserProfile()
      .then((profile) => {
        if (active) setCloudProfile(profile);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [cloudSession?.user?.id, cloudSession?.user?.updated_at]);

  useEffect(() => {
    if (api) {
      loadSettings();
    } else {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  async function loadSettings() {
    setLoading(true);
    try {
      const res = await axios.get(`${api}/settings`);
      if (res.data?.success) {
        const env = res.data.env || {};
        const auto = res.data.automation || {};
        const steam = res.data.steam || {};

        setForm({
          serverIp: env.serverIp || "",
          targetMac: env.targetMac || "",
          port: env.port || 3060,
          frontendPort: env.frontendPort || 8060,
          gameFolder: env.gameFolder || "",
          steamApiKey: env.steamApiKey || "",
          steamUserId: env.steamUserId || steam.steamUserId || "",
          steamGridDbKey: env.steamGridDbKey || "",
          supabaseUrl: env.supabaseUrl || "",
          supabaseKey: env.supabaseKey || "",
          supabaseEmail: env.supabaseEmail || "",
          supabasePassword: env.supabasePassword || "",
          apiToken: env.apiToken || "",
          autoDetectGames:
            auto.autoDetectGames !== undefined ? Boolean(auto.autoDetectGames) : true,
          monitorIntervalSec: Number(auto.monitorIntervalSec) || 8,
          shutdownTimerSec: Number(auto.shutdownTimerSec) || 30,
          defaultCloseMode: auto.defaultCloseMode || "force",
          touchpadSensitivity: Number(auto.touchpadSensitivity) || 2.1,
          volumeStep: Number(auto.volumeStep) || 3,
          autoBackupSaves:
            auto.autoBackupSaves !== undefined ? Boolean(auto.autoBackupSaves) : true,
          maxSaveBackupsPerGame: Number(auto.maxSaveBackupsPerGame) || 5,
          uploadFolder: auto.uploadFolder || "",
        });

        if (res.data.wol?.mac) {
          syncLearnedWolConfig(res.data.wol);
        }
      }
    } catch (err) {
      console.error("Erro carregando configurações:", err);
      showToast?.("Falha ao carregar configurações do servidor", "error");
    } finally {
      setLoading(false);
    }
  }

  async function syncAllAchievements() {
    fireHaptic(30);
    setSyncingAllAchievements(true);
    try {
      const res = await axios.post(`${api}/steam/sync-all-achievements`);
      if (res.data?.success) {
        showToast?.(res.data.message || "Conquistas sincronizadas com sucesso!", "success");
        if (onReloadGames) onReloadGames();
      } else {
        showToast?.(res.data?.message || "Falha na sincronização", "error");
      }
    } catch (err) {
      showToast?.(err.response?.data?.message || "Erro ao sincronizar conquistas", "error");
    } finally {
      setSyncingAllAchievements(false);
    }
  }

  async function handleSave(e) {
    if (e) e.preventDefault();
    fireHaptic(35);
    setSaving(true);

    try {
      const newApiToken = String(form.apiToken || "").trim();
      const res = await axios.put(`${api}/settings`, {
        env: {
          serverIp: String(form.serverIp || "").trim(),
          targetMac: String(form.targetMac || "").trim(),
          port: Number(form.port) || 3060,
          frontendPort: Number(form.frontendPort) || 8060,
          gameFolder: String(form.gameFolder || "").trim(),
          steamApiKey: String(form.steamApiKey || "").trim(),
          steamUserId: String(form.steamUserId || "").trim(),
          steamGridDbKey: String(form.steamGridDbKey || "").trim(),
          supabaseUrl: String(form.supabaseUrl || "").trim(),
          supabaseKey: String(form.supabaseKey || "").trim(),
          supabaseEmail: String(form.supabaseEmail || "").trim(),
          supabasePassword: String(form.supabasePassword || "").trim(),
          apiToken: newApiToken,
        },
        automation: {
          autoDetectGames: Boolean(form.autoDetectGames),
          monitorIntervalSec: Number(form.monitorIntervalSec) || 8,
          shutdownTimerSec: Number(form.shutdownTimerSec) || 30,
          defaultCloseMode: form.defaultCloseMode === "soft" ? "soft" : "force",
          touchpadSensitivity: Number(form.touchpadSensitivity) || 2.1,
          volumeStep: Number(form.volumeStep) || 3,
          autoBackupSaves: Boolean(form.autoBackupSaves),
          maxSaveBackupsPerGame: Number(form.maxSaveBackupsPerGame) || 5,
          uploadFolder: (form.uploadFolder || "").trim(),
        },
      });

      if (res.data?.success) {
        if (newApiToken) {
          setApiToken(newApiToken, { remember: true });
        }
        if (res.data.wol?.mac) {
          syncLearnedWolConfig(res.data.wol);
        }
        showToast?.(res.data.message || "Configurações salvas com sucesso!", "success");
        if (onReloadGames) onReloadGames();

        setForm((prev) => ({
          ...prev,
          steamApiKey: "",
          steamGridDbKey: "",
          supabaseKey: "",
          supabasePassword: "",
          apiToken: "",
        }));
      }
    } catch (err) {
      console.error("Erro salvando:", err);
      showToast?.(err.response?.data?.message || "Erro ao salvar configurações", "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleLinkGoogle() {
    fireHaptic(20);
    setLinkingGoogle(true);
    setGoogleFeedback(null);
    try {
      const result = await linkGoogleAccount({ keepHost: true });
      if (result?.alreadyLinked) {
        await onRefreshCloudSession?.();
        const msg = result.identity?.email
          ? `Conta Google já vinculada (${result.identity.email}).`
          : "Sua conta Google já está vinculada a este perfil.";
        setGoogleFeedback({ type: "success", message: msg });
        showToast?.(msg, "success");
        setLinkingGoogle(false);
        return;
      }
      // Redirecionamento iniciado (Chrome no Android ou mesma aba na Web)
      showToast?.("Abrindo autenticação do Google...", "info");
      setTimeout(() => setLinkingGoogle(false), 6000);
    } catch (err) {
      const msg = err?.message || "Erro ao vincular conta Google.";
      setGoogleFeedback({ type: "error", message: msg });
      showToast?.(msg, "error");
      setLinkingGoogle(false);
    }
  }

  async function handleRefreshAccountStatus() {
    fireHaptic(15);
    setLinkingGoogle(true);
    setGoogleFeedback(null);
    try {
      const updated = await onRefreshCloudSession?.();
      const profile = await getUserProfile();
      setCloudProfile(profile);
      const refreshedGoogle = getGoogleIdentity(updated?.user);
      if (refreshedGoogle) {
        showToast?.(
          `Conta Google ativa: ${refreshedGoogle.email || "vinculada"}`,
          "success"
        );
      } else {
        showToast?.("Status da conta atualizado.", "info");
      }
    } catch (err) {
      showToast?.(err?.message || "Erro ao atualizar status da conta.", "error");
    } finally {
      setLinkingGoogle(false);
    }
  }

  async function handleDeleteAccount() {
    fireHaptic(30);
    const ok = window.confirm(
      "Tem certeza que deseja excluir permanentemente sua conta e todos os dados na nuvem? Esta ação não pode ser desfeita."
    );
    if (!ok) return;
    try {
      await deleteCloudAccount();
      showToast?.("Conta excluída com sucesso.", "info");
      onOpenConnection?.();
    } catch (err) {
      showToast?.(err?.message || "Erro ao excluir conta.", "error");
    }
  }

  async function handleLinkSteam() {
    fireHaptic(20);
    setLinkingSteam(true);
    try {
      await linkSteamAccount({ keepHost: true });
      setTimeout(() => setLinkingSteam(false), 6000);
    } catch (err) {
      showToast?.(err?.message || "Configure o Supabase Cloud para vincular a Steam.", "info");
      setLinkingSteam(false);
    }
  }

  async function handleSyncSteamProfile() {
    fireHaptic(25);
    setSyncingSteamProfile(true);
    setSteamSyncNotice(null);
    try {
      const res = await syncSteamLibrary();
      if (res?.profile) setCloudProfile((prev) => ({ ...prev, ...res.profile }));
      if (res?.isPrivateProfile) {
        const guide =
          res.message ||
          "Sua lista de jogos está privada na Steam. Abra Steam > Perfil > Editar Perfil > Privacidade e defina 'Detalhes dos jogos' como Público.";
        setSteamSyncNotice({ type: "warning", message: guide });
        showToast?.(guide, "warning");
      } else {
        const count = Number(res?.importedCount) || 0;
        const msg =
          count > 0
            ? `Biblioteca Steam sincronizada! ${count} jogos atualizados no seu perfil.`
            : "Perfil Steam sincronizado com sucesso!";
        setSteamSyncNotice({ type: "success", message: msg });
        showToast?.(msg, "success");
      }
    } catch (err) {
      showToast?.(err?.message || "Erro ao sincronizar biblioteca Steam.", "error");
    } finally {
      setSyncingSteamProfile(false);
    }
  }

  const currentSection =
    SETTINGS_SECTIONS.find((s) => s.id === activeTab) || SETTINGS_SECTIONS[0];

  return (
    <div className="settings-shell">
      {/* Cabeçalho Superior */}
      <header className="settings-topbar">
        <div className="settings-topbar__titles">
          <div className="page-header__title-row">
            <Settings
              size={20}
              className="page-header__icon page-header__icon--nav"
              aria-hidden="true"
            />
            <h2 className="page-title">Configurações</h2>
          </div>
          <p className="page-subtitle">
            Gerencie sua conta, integração Steam e preferências de automação
          </p>
        </div>

        <div className="settings-topbar__actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onBack}
            aria-label="Voltar para a biblioteca"
          >
            <ArrowLeft size={16} />
            <span>Biblioteca</span>
          </button>

          {activeTab === "automation" && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleSave}
              disabled={saving || loading}
            >
              {saving ? <Loader2 size={16} className="spin" /> : <Save size={16} />}
              <span>{saving ? "Salvando..." : "Salvar"}</span>
            </button>
          )}
        </div>
      </header>

      {/* Painel Lateral em Lista + Área de Conteúdo Dinâmico */}
      <div className="settings-layout">
        <nav
          className="settings-sidebar"
          role="tablist"
          aria-label="Seções de configurações"
          aria-orientation="vertical"
        >
          {SETTINGS_SECTIONS.map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`settings-nav-item${active ? " is-active" : ""}`}
                onClick={() => {
                  if (!active) {
                    fireHaptic(15);
                    setActiveTab(id);
                  }
                }}
              >
                <Icon
                  size={17}
                  strokeWidth={active ? 2.3 : 1.9}
                  className="settings-nav-item__icon"
                  aria-hidden="true"
                />
                <span>{label}</span>
                <ChevronRight
                  size={15}
                  className="settings-nav-item__chevron"
                  aria-hidden="true"
                />
              </button>
            );
          })}
        </nav>

        <main className="settings-main" role="tabpanel">
          <div className="settings-section-head">
            <h3>{currentSection.title}</h3>
            <p>{currentSection.subtitle}</p>
          </div>

          {loading ? (
            <div className="settings-loading">
              <Loader2 size={20} className="spin" />
              <span>Carregando configurações...</span>
            </div>
          ) : (
            <>
              {/* SEÇÃO 1: CONTA */}
              {activeTab === "account" && (
                <>
                  <div className="settings-group">
                    <span className="settings-group__label">Perfil na Nuvem</span>
                    <div className="settings-list">
                      <div className="settings-row">
                        <div className="settings-row__info">
                          <div className="settings-row__title-line">
                            <span className="settings-row__title">{activeDisplayName}</span>
                            <span
                              className={`settings-badge ${
                                cloudSession ? "settings-badge--ok" : "settings-badge--neutral"
                              }`}
                            >
                              <span className="settings-badge__dot" />
                              {cloudSession ? "Conectado" : "Modo Local"}
                            </span>
                          </div>
                          <p className="settings-row__desc">
                            {linkedSteamId ? (
                              <>
                                Steam vinculada: <code>{linkedSteamId}</code>
                                {googleIdentity?.email ? ` • Google: ${googleIdentity.email}` : ""}
                              </>
                            ) : googleIdentity?.email ? (
                              <>Conta vinculada ao e-mail {googleIdentity.email}.</>
                            ) : (
                              "Seus PCs, jogos e saves ficam vinculados exclusivamente à sua conta."
                            )}
                          </p>
                        </div>
                      </div>

                      {isCloudAuthConfigured && (
                        <div className="settings-row settings-row--stack-mobile">
                          <div className="settings-row__info">
                            <div className="settings-row__title-line">
                              <span className="settings-row__title">Conta Google</span>
                              <span
                                className={`settings-badge ${
                                  googleIdentity
                                    ? "settings-badge--ok"
                                    : cloudSession
                                      ? "settings-badge--warn"
                                      : "settings-badge--neutral"
                                }`}
                              >
                                <span className="settings-badge__dot" />
                                {googleIdentity
                                  ? "Vinculada"
                                  : cloudSession
                                    ? "Não vinculada"
                                    : "Desconectada"}
                              </span>
                            </div>
                            <p className="settings-row__desc">
                              {googleIdentity
                                ? `Conectada como ${googleIdentity.email || "Conta Google"}. Você pode entrar com Google ou Steam no mesmo perfil.`
                                : cloudSession
                                  ? "Vincule o login com Google para acessar este mesmo perfil em qualquer dispositivo."
                                  : "Entre com sua conta Google para sincronizar PCs, jogos e saves na nuvem."}
                            </p>
                            {googleFeedback && (
                              <p
                                className={`settings-row__feedback settings-row__feedback--${googleFeedback.type}`}
                                role="status"
                              >
                                {googleFeedback.message}
                              </p>
                            )}
                          </div>
                          <div className="settings-row__control">
                            {googleIdentity ? (
                              <button
                                type="button"
                                className="btn btn-secondary"
                                disabled={linkingGoogle}
                                onClick={handleRefreshAccountStatus}
                              >
                                {linkingGoogle ? (
                                  <Loader2 size={15} className="spin" />
                                ) : (
                                  <CheckCircle2 size={15} />
                                )}
                                <span>{linkingGoogle ? "Atualizando..." : "Google Conectado"}</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-primary"
                                disabled={linkingGoogle}
                                onClick={handleLinkGoogle}
                              >
                                {linkingGoogle ? (
                                  <Loader2 size={15} className="spin" />
                                ) : (
                                  <Globe size={15} />
                                )}
                                <span>
                                  {linkingGoogle
                                    ? "Conectando..."
                                    : cloudSession
                                      ? "Vincular Conta Google"
                                      : "Entrar com Google"}
                                </span>
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {isCloudAuthConfigured && cloudSession && (
                    <div className="settings-group">
                      <span className="settings-group__label">Privacidade & Dados</span>
                      <div className="settings-list">
                        <div className="settings-row settings-row--danger settings-row--stack-mobile">
                          <div className="settings-row__info">
                            <span className="settings-row__title">Excluir conta e dados</span>
                            <p className="settings-row__desc">
                              Remove permanentemente sua conta e todos os PCs, jogos e saves associados na nuvem.
                            </p>
                          </div>
                          <div className="settings-row__control">
                            <button
                              type="button"
                              className="btn btn-danger-soft"
                              onClick={handleDeleteAccount}
                            >
                              <Trash2 size={15} />
                              <span>Excluir minha conta</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* SEÇÃO 2: STEAM */}
              {activeTab === "steam" && (
                <>
                  <div className="settings-group">
                    <span className="settings-group__label">Conta Vinculada</span>
                    <div className="settings-list">
                      <div className="settings-row settings-row--stack-mobile">
                        <div className="settings-row__info">
                          <div className="settings-row__title-line">
                            <span className="settings-row__title">Conta Steam</span>
                            <span
                              className={`settings-badge ${
                                linkedSteamId
                                  ? "settings-badge--ok"
                                  : "settings-badge--warn"
                              }`}
                            >
                              <span className="settings-badge__dot" />
                              {linkedSteamId ? "Vinculada" : "Não vinculada"}
                            </span>
                          </div>
                          <p className="settings-row__desc">
                            {linkedSteamId ? (
                              <>
                                {activeDisplayName} • SteamID64:{" "}
                                <code>{linkedSteamId}</code>
                              </>
                            ) : (
                              "Vincule sua conta Steam para sincronizar conquistas e tempo de jogo automaticamente sem precisar de API Key."
                            )}
                          </p>
                        </div>
                        <div className="settings-row__control">
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={linkingSteam}
                            onClick={handleLinkSteam}
                          >
                            {linkingSteam ? (
                              <Loader2 size={15} className="spin" />
                            ) : (
                              <Gamepad2 size={15} />
                            )}
                            <span>
                              {linkingSteam
                                ? "Conectando..."
                                : linkedSteamId
                                  ? "Trocar Conta Steam"
                                  : "Vincular Conta Steam"}
                            </span>
                          </button>
                        </div>
                      </div>

                      {linkedSteamId && (
                        <div className="settings-row settings-row--stack-mobile">
                          <div className="settings-row__info">
                            <span className="settings-row__title">Atualizar perfil Steam</span>
                            <p className="settings-row__desc">
                              Busca novamente seu nome de exibição e avatar público diretamente da Steam.
                            </p>
                          </div>
                          <div className="settings-row__control">
                            <button
                              type="button"
                              className="btn btn-secondary"
                              disabled={syncingSteamProfile}
                              onClick={handleSyncSteamProfile}
                            >
                              <RefreshCw
                                size={15}
                                className={syncingSteamProfile ? "spin" : ""}
                              />
                              <span>
                                {syncingSteamProfile ? "Sincronizando..." : "Sincronizar Biblioteca"}
                              </span>
                            </button>
                          </div>
                          {steamSyncNotice && (
                            <p
                              className={`settings-sync-notice settings-sync-notice--${steamSyncNotice.type}`}
                              style={{ marginTop: "0.65rem", fontSize: "0.82rem", lineHeight: 1.45 }}
                            >
                              {steamSyncNotice.message}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="settings-group">
                    <span className="settings-group__label">Biblioteca & Conquistas</span>
                    <div className="settings-list">
                      <div className="settings-row settings-row--stack-mobile">
                        <div className="settings-row__info">
                          <span className="settings-row__title">
                            Sincronização em massa de conquistas
                          </span>
                          <p className="settings-row__desc">
                            Percorre todos os jogos vinculados à Steam e atualiza o banco local com seu progresso.
                          </p>
                        </div>
                        <div className="settings-row__control">
                          <button
                            type="button"
                            className="btn btn-secondary"
                            onClick={syncAllAchievements}
                            disabled={syncingAllAchievements}
                          >
                            {syncingAllAchievements ? (
                              <Loader2 size={15} className="spin" />
                            ) : (
                              <Trophy size={15} />
                            )}
                            <span>
                              {syncingAllAchievements ? "Sincronizando..." : "Sincronizar Tudo"}
                            </span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* SEÇÃO 3: AUTOMAÇÃO */}
              {activeTab === "automation" && (
                <form onSubmit={handleSave} className="settings-main">
                  <div className="settings-group">
                    <span className="settings-group__label">Monitoramento & Backups</span>
                    <div className="settings-list">
                      <div className="settings-row">
                        <div className="settings-row__info">
                          <span className="settings-row__title">
                            Detecção automática de jogos
                          </span>
                          <p className="settings-row__desc">
                            Contabiliza o tempo mesmo se o jogo for iniciado pela Steam, Epic ou Explorer.
                          </p>
                        </div>
                        <div className="settings-row__control">
                          <label className="toggle-switch">
                            <input
                              type="checkbox"
                              checked={form.autoDetectGames}
                              onChange={(e) =>
                                setForm((prev) => ({
                                  ...prev,
                                  autoDetectGames: e.target.checked,
                                }))
                              }
                            />
                            <span className="toggle-slider" />
                          </label>
                        </div>
                      </div>

                      <div className="settings-row">
                        <div className="settings-row__info">
                          <span className="settings-row__title">
                            Backup automático de saves ao fechar
                          </span>
                          <p className="settings-row__desc">
                            Envia saves não-Steam compactados para a nuvem quando houver novo progresso.
                          </p>
                        </div>
                        <div className="settings-row__control">
                          <label className="toggle-switch">
                            <input
                              type="checkbox"
                              checked={form.autoBackupSaves}
                              onChange={(e) =>
                                setForm((prev) => ({
                                  ...prev,
                                  autoBackupSaves: e.target.checked,
                                }))
                              }
                            />
                            <span className="toggle-slider" />
                          </label>
                        </div>
                      </div>

                      <div className="settings-row">
                        <div className="settings-row__info">
                          <label
                            className="settings-row__title"
                            htmlFor="maxSaveBackupsPerGame"
                          >
                            Versões de save mantidas por jogo
                          </label>
                          <p className="settings-row__desc">
                            Versões mais antigas são removidas automaticamente (padrão: 5).
                          </p>
                        </div>
                        <div className="settings-row__control">
                          <input
                            id="maxSaveBackupsPerGame"
                            type="number"
                            min="1"
                            max="25"
                            className="settings-input settings-input--sm"
                            value={form.maxSaveBackupsPerGame}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                maxSaveBackupsPerGame: parseInt(e.target.value, 10) || 5,
                              }))
                            }
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="settings-group">
                    <span className="settings-group__label">
                      Transferência de Arquivos (Celular → PC)
                    </span>
                    <div className="settings-list">
                      <div className="settings-row settings-row--stack-mobile">
                        <div className="settings-row__info">
                          <label className="settings-row__title" htmlFor="uploadFolder">
                            Pasta de destino no PC
                          </label>
                          <p className="settings-row__desc">
                            Deixe em branco para usar <code>Downloads\GameLauncher</code> (criada automaticamente).
                          </p>
                        </div>
                        <div className="settings-row__control">
                          <input
                            id="uploadFolder"
                            type="text"
                            className="settings-input settings-input--wide"
                            placeholder="Downloads\GameLauncher"
                            value={form.uploadFolder}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                uploadFolder: e.target.value,
                              }))
                            }
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="settings-group">
                    <span className="settings-group__label">Controle & Processos</span>
                    <div className="settings-list">
                      <div className="settings-row">
                        <div className="settings-row__info">
                          <label className="settings-row__title" htmlFor="monitorInterval">
                            Intervalo do monitor (s)
                          </label>
                          <p className="settings-row__desc">
                            Frequência de verificação de processos ativos no PC (recomendado: 8s).
                          </p>
                        </div>
                        <div className="settings-row__control">
                          <input
                            id="monitorInterval"
                            type="number"
                            min="2"
                            max="60"
                            className="settings-input settings-input--sm"
                            value={form.monitorIntervalSec}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                monitorIntervalSec: parseInt(e.target.value, 10) || 8,
                              }))
                            }
                          />
                        </div>
                      </div>

                      <div className="settings-row">
                        <div className="settings-row__info">
                          <label className="settings-row__title" htmlFor="volumeStep">
                            Passo de volume (%)
                          </label>
                          <p className="settings-row__desc">
                            Incremento aplicado ao ajustar o volume do PC pelo controle remoto.
                          </p>
                        </div>
                        <div className="settings-row__control">
                          <input
                            id="volumeStep"
                            type="number"
                            min="1"
                            max="20"
                            className="settings-input settings-input--sm"
                            value={form.volumeStep}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                volumeStep: parseInt(e.target.value, 10) || 3,
                              }))
                            }
                          />
                        </div>
                      </div>

                      <div className="settings-row">
                        <div className="settings-row__info">
                          <label className="settings-row__title" htmlFor="touchpadSensitivity">
                            Sensibilidade do touchpad virtual
                          </label>
                          <p className="settings-row__desc">
                            Velocidade do cursor ao usar a tela do celular como mouse (0.5 a 5.0).
                          </p>
                        </div>
                        <div className="settings-row__control">
                          <input
                            id="touchpadSensitivity"
                            type="number"
                            step="0.1"
                            min="0.5"
                            max="5.0"
                            className="settings-input settings-input--sm"
                            value={form.touchpadSensitivity}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                touchpadSensitivity: parseFloat(e.target.value) || 2.1,
                              }))
                            }
                          />
                        </div>
                      </div>

                      <div className="settings-row settings-row--stack-mobile">
                        <div className="settings-row__info">
                          <label className="settings-row__title" htmlFor="defaultCloseMode">
                            Método padrão de fechamento
                          </label>
                          <p className="settings-row__desc">
                            Como o servidor encerra jogos em execução ao tocar em Fechar.
                          </p>
                        </div>
                        <div className="settings-row__control">
                          <select
                            id="defaultCloseMode"
                            className="settings-select"
                            value={form.defaultCloseMode}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                defaultCloseMode: e.target.value,
                              }))
                            }
                          >
                            <option value="force">Forçar imediato (taskkill /F)</option>
                            <option value="soft">Fechamento suave (WM_CLOSE)</option>
                          </select>
                        </div>
                      </div>
                    </div>
                  </div>

                  {appUpdate && appUpdate.selfUpdateEnabled && (
                    <div className="settings-group">
                      <span className="settings-group__label">
                        Atualizações do Aplicativo (APK)
                      </span>
                      <div className="settings-list">
                        <div className="settings-row settings-row--stack-mobile">
                          <div className="settings-row__info">
                            <div className="settings-row__title-line">
                              <span className="settings-row__title">
                                {appUpdate.hasUpdate
                                  ? `Nova versão v${appUpdate.updateInfo?.latestVersion} disponível`
                                  : `Versão instalada: v${appUpdate.installedVersion}`}
                              </span>
                              <span
                                className={`settings-badge ${
                                  appUpdate.hasUpdate
                                    ? "settings-badge--warn"
                                    : "settings-badge--ok"
                                }`}
                              >
                                <span className="settings-badge__dot" />
                                {appUpdate.hasUpdate ? "Atualização" : "Atualizado"}
                              </span>
                            </div>
                            <p className="settings-row__desc">
                              {appUpdate.hasUpdate
                                ? `Versão atual: v${appUpdate.installedVersion} → v${appUpdate.updateInfo?.latestVersion}`
                                : appUpdate.lastCheckedAt
                                  ? `Última verificação: ${new Date(
                                      appUpdate.lastCheckedAt
                                    ).toLocaleString("pt-BR")}`
                                  : "Verifica novas versões no GitHub Releases com validação SHA-256."}
                            </p>
                          </div>
                          <div className="settings-row__control">
                            <button
                              type="button"
                              className="btn btn-secondary"
                              disabled={appUpdate.isBusy}
                              onClick={() => {
                                fireHaptic(15);
                                appUpdate.checkForUpdates({
                                  force: true,
                                  silent: false,
                                  openIfAvailable: true,
                                });
                              }}
                            >
                              {appUpdate.status === "checking" ? (
                                <Loader2 size={15} className="spin" />
                              ) : (
                                <RefreshCw size={15} />
                              )}
                              <span>
                                {appUpdate.status === "checking"
                                  ? "Verificando…"
                                  : "Buscar Atualizações"}
                              </span>
                            </button>

                            {appUpdate.hasUpdate && (
                              <button
                                type="button"
                                className="btn btn-primary"
                                disabled={appUpdate.isBusy}
                                onClick={() => {
                                  fireHaptic(15);
                                  appUpdate.openSheet();
                                }}
                              >
                                <Download size={15} />
                                <span>Atualizar</span>
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="settings-row">
                          <div className="settings-row__info">
                            <span className="settings-row__title">
                              Buscar atualizações automaticamente
                            </span>
                            <p className="settings-row__desc">
                              Verifica silenciosamente ao abrir o aplicativo e avisa quando houver nova versão.
                            </p>
                          </div>
                          <div className="settings-row__control">
                            <label className="toggle-switch">
                              <input
                                type="checkbox"
                                checked={appUpdate.autoCheckEnabled}
                                onChange={(e) => appUpdate.toggleAutoCheck(e.target.checked)}
                              />
                              <span className="toggle-slider" />
                            </label>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="settings-save-bar">
                    <button type="button" className="btn btn-secondary" onClick={onBack}>
                      Cancelar
                    </button>
                    <button type="submit" className="btn btn-primary" disabled={saving}>
                      {saving ? <Loader2 size={16} className="spin" /> : <Save size={16} />}
                      <span>{saving ? "Salvando alterações..." : "Salvar configurações"}</span>
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
