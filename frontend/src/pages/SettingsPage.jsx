import React, { useState, useEffect } from "react";
import axios from "axios";
import {
  ArrowLeft,
  ChevronRight,
  Gamepad2,
  Loader2,
  Save,
  Settings,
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
import {
  normalizeTouchpadSensitivity,
  TOUCHPAD_SENSITIVITY_DEFAULT,
} from "../lib/touchpadSensitivity";
import "../styles/settings-panel.css";
import AccountSection from "./settings/AccountSection";
import SteamSection from "./settings/SteamSection";
import AutomationSection from "./settings/AutomationSection";

const SETTINGS_SECTIONS = [
  {
    id: "account",
    label: "Conta",
    title: "Conta & Privacidade",
    subtitle: "Gerencie seu perfil SyncRemote PC na Cloud, provedores vinculados e exclusão de dados.",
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
  onAutomationSaved,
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
    touchpadSensitivity: TOUCHPAD_SENSITIVITY_DEFAULT,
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
    "Usuário SyncRemote PC";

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
      if (res.data) {
        const env = res.data.env || {};
        const auto = res.data.automation || {};
        const steam = res.data.steam || {};
        const savedUploadFolder =
          res.data.uploadFolder !== undefined
            ? res.data.uploadFolder
            : auto.uploadFolder || "";

        setForm({
          serverIp: res.data.serverIp || env.serverIp || "",
          targetMac: res.data.wolMac || env.targetMac || "",
          port: res.data.port || env.port || 3060,
          frontendPort: res.data.frontendPort || env.frontendPort || 8060,
          gameFolder: res.data.gameFolder || env.gameFolder || "",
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
          touchpadSensitivity: normalizeTouchpadSensitivity(auto.touchpadSensitivity),
          autoBackupSaves:
            auto.autoBackupSaves !== undefined ? Boolean(auto.autoBackupSaves) : true,
          maxSaveBackupsPerGame: Number(auto.maxSaveBackupsPerGame) || 2,
          uploadFolder: savedUploadFolder || "",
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

  const [savingUploadFolder, setSavingUploadFolder] = useState(false);
  const [uploadFolderError, setUploadFolderError] = useState("");

  async function handleSaveUploadFolder() {
    fireHaptic(25);
    setSavingUploadFolder(true);
    setUploadFolderError("");
    try {
      const target = String(form.uploadFolder || "").trim();
      const res = await axios.put(`${api}/settings`, {
        uploadFolder: target,
      });
      if (res.data?.success) {
        const saved = res.data?.settings?.uploadFolder ?? target;
        setForm((prev) => ({ ...prev, uploadFolder: saved }));
        showToast?.(res.data?.message || "Pasta de destino salva com sucesso", "success");
      }
    } catch (err) {
      const msg =
        err?.response?.data?.message ||
        "Pasta não encontrada no PC. Verifique o caminho e tente novamente.";
      setUploadFolderError(msg);
      showToast?.(msg, "error");
    } finally {
      setSavingUploadFolder(false);
    }
  }

  async function handleSave(e) {
    if (e) e.preventDefault();
    fireHaptic(35);
    setSaving(true);
    setUploadFolderError("");

    try {
      const newApiToken = String(form.apiToken || "").trim();
      const res = await axios.put(`${api}/settings`, {
        uploadFolder: (form.uploadFolder || "").trim(),
        gameFolder: String(form.gameFolder || "").trim(),
        wolMac: String(form.targetMac || "").trim(),
        automation: {
          autoDetectGames: Boolean(form.autoDetectGames),
          monitorIntervalSec: Number(form.monitorIntervalSec) || 8,
          shutdownTimerSec: Number(form.shutdownTimerSec) || 30,
          defaultCloseMode: form.defaultCloseMode === "soft" ? "soft" : "force",
          touchpadSensitivity: normalizeTouchpadSensitivity(form.touchpadSensitivity),
          autoBackupSaves: Boolean(form.autoBackupSaves),
          maxSaveBackupsPerGame: Number(form.maxSaveBackupsPerGame) || 2,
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
        // Aplica na hora a nova sensibilidade/timers no Controle (sem reiniciar o app)
        onAutomationSaved?.(res.data?.settings?.automation);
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
      "Tem certeza que deseja excluir permanentemente sua conta e todos os dados na Cloud? Esta ação não pode ser desfeita."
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
      showToast?.(err?.message || "Entre na sua conta Cloud para vincular a Steam.", "info");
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
                <AccountSection
                  activeDisplayName={activeDisplayName}
                  cloudSession={cloudSession}
                  googleFeedback={googleFeedback}
                  googleIdentity={googleIdentity}
                  handleDeleteAccount={handleDeleteAccount}
                  handleLinkGoogle={handleLinkGoogle}
                  handleRefreshAccountStatus={handleRefreshAccountStatus}
                  linkedSteamId={linkedSteamId}
                  linkingGoogle={linkingGoogle}
                />
              )}

              {/* SEÇÃO 2: STEAM */}
              {activeTab === "steam" && (
                <SteamSection
                  activeDisplayName={activeDisplayName}
                  handleLinkSteam={handleLinkSteam}
                  handleSyncSteamProfile={handleSyncSteamProfile}
                  linkedSteamId={linkedSteamId}
                  linkingSteam={linkingSteam}
                  steamSyncNotice={steamSyncNotice}
                  syncingSteamProfile={syncingSteamProfile}
                />
              )}

              {/* SEÇÃO 3: AUTOMAÇÃO */}
              {activeTab === "automation" && (
                <AutomationSection
                  appUpdate={appUpdate}
                  fireHaptic={fireHaptic}
                  form={form}
                  handleSave={handleSave}
                  handleSaveUploadFolder={handleSaveUploadFolder}
                  onBack={onBack}
                  saving={saving}
                  savingUploadFolder={savingUploadFolder}
                  setForm={setForm}
                  setUploadFolderError={setUploadFolderError}
                  uploadFolderError={uploadFolderError}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
