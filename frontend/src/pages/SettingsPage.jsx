import React, { useState, useEffect } from "react";
import axios from "axios";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Gamepad2,
  Globe,
  HardDrive,
  Info,
  Loader2,
  RefreshCw,
  Save,
  Search,
  Settings,
  Smartphone,
  Trophy,
  Upload,
  Wifi,
  X,
  Zap,
} from "lucide-react";
import { getServerConfig, isNativeApp, setApiToken } from "../api";
import { deleteCloudAccount, isCloudAuthConfigured } from "../lib/supabaseCloud";
import { formatMacInput, getWolConfig, syncLearnedWolConfig } from "../lib/wol";

const SETTINGS_TABS = [
  { id: "steam", label: "Steam & Conquistas", Icon: Gamepad2 },
  { id: "supabase", label: "Supabase Cloud", Icon: Cloud },
  { id: "automation", label: "Automação", Icon: Zap },
];

const VALID_TAB_IDS = new Set(SETTINGS_TABS.map((t) => t.id));

export default function SettingsPage({
  api,
  onBack,
  showToast,
  triggerHaptic,
  initialTab = "steam",
  onReloadGames,
  onOpenConnection,
  appUpdate,
}) {
  const [activeTab, setActiveTab] = useState(() =>
    VALID_TAB_IDS.has(initialTab) ? initialTab : "steam"
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Estados de visualização de senhas/chaves
  const [showSteamKey, setShowSteamKey] = useState(false);
  const [showSteamGridKey, setShowSteamGridKey] = useState(false);
  const [showSupabaseKey, setShowSupabaseKey] = useState(false);
  const [showSupabasePassword, setShowSupabasePassword] = useState(false);
  const [showApiToken, setShowApiToken] = useState(false);

  // Metadados de segredos já salvos no backend
  const [secretsMeta, setSecretsMeta] = useState({
    hasSteamApiKey: false,
    steamApiKeyHint: "",
    steamUserId: "",
    hasSteamGridDbKey: false,
    steamGridDbKeyHint: "",
    hasSupabaseKey: false,
    supabaseKeyHint: "",
    hasSupabasePassword: false,
    hasApiToken: false,
    apiTokenHint: "",
  });

  // Formulário de configurações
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

  // Validação da pasta e rede
  const [folderValidation, setFolderValidation] = useState(null);
  const [validatingFolder, setValidatingFolder] = useState(false);
  const [networkInterfaces, setNetworkInterfaces] = useState([]);

  // Testes de API
  const [testingSteamKey, setTestingSteamKey] = useState(false);
  const [steamKeyTestResult, setSteamKeyTestResult] = useState(null);
  const [detectingSteamUser, setDetectingSteamUser] = useState(false);
  const [detectedSteamData, setDetectedSteamData] = useState(null);
  const [syncingAllAchievements, setSyncingAllAchievements] = useState(false);

  const [testingGridKey, setTestingGridKey] = useState(false);
  const [gridKeyTestResult, setGridKeyTestResult] = useState(null);

  // Supabase
  const [supabaseStatus, setSupabaseStatus] = useState(null);
  const [_supabaseLoading, setSupabaseLoading] = useState(false);
  const [supabaseSyncing, setSupabaseSyncing] = useState(false);
  const [backingUpAllSaves, setBackingUpAllSaves] = useState(false);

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

        setSecretsMeta({
          hasSteamApiKey: Boolean(env.hasSteamApiKey || steam.hasApiKey),
          steamApiKeyHint: env.steamApiKeyHint || steam.apiKeyHint || "",
          steamUserId: env.steamUserId || steam.steamUserId || "",
          hasSteamGridDbKey: Boolean(env.hasSteamGridDbKey),
          steamGridDbKeyHint: env.steamGridDbKeyHint || "",
          hasSupabaseKey: Boolean(env.hasSupabaseKey),
          supabaseKeyHint: env.supabaseKeyHint || "",
          hasSupabasePassword: Boolean(env.hasSupabasePassword),
          hasApiToken: Boolean(env.hasApiToken),
          apiTokenHint: env.apiTokenHint || "",
        });

        if (steam.detected) {
          setDetectedSteamData(steam.detected);
        }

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
          autoDetectGames: auto.autoDetectGames !== undefined ? Boolean(auto.autoDetectGames) : true,
          monitorIntervalSec: Number(auto.monitorIntervalSec) || 8,
          shutdownTimerSec: Number(auto.shutdownTimerSec) || 30,
          defaultCloseMode: auto.defaultCloseMode || "force",
          touchpadSensitivity: Number(auto.touchpadSensitivity) || 2.1,
          volumeStep: Number(auto.volumeStep) || 3,
          autoBackupSaves: auto.autoBackupSaves !== undefined ? Boolean(auto.autoBackupSaves) : true,
          maxSaveBackupsPerGame: Number(auto.maxSaveBackupsPerGame) || 5,
          uploadFolder: auto.uploadFolder || "",
        });

        if (res.data.wol?.mac) {
          syncLearnedWolConfig(res.data.wol);
        }

        if (res.data.folderStatus) {
          setFolderValidation(res.data.folderStatus);
        }
        if (Array.isArray(res.data.networkInterfaces)) {
          setNetworkInterfaces(res.data.networkInterfaces);
        }

        checkSupabaseStatus();
      }
    } catch (err) {
      console.error("Erro carregando configurações:", err);
      showToast("Falha ao carregar configurações do servidor", "error");
    } finally {
      setLoading(false);
    }
  }

  // Detectar Steam automaticamente do PC
  async function detectSteamLocal() {
    if (triggerHaptic) triggerHaptic(20);
    setDetectingSteamUser(true);
    try {
      const res = await axios.post(`${api}/settings/detect-steam`);
      if (res.data?.success) {
        setDetectedSteamData(res.data);
        if (res.data.steamId64) {
          setForm((prev) => ({ ...prev, steamUserId: res.data.steamId64 }));
          showToast(
            `SteamID64 detectado: ${res.data.steamId64} (Conta: ${res.data.accountId})`,
            "success"
          );
        } else {
          showToast("Steam instalada detectada, mas nenhum usuário ativo logado.", "warning");
        }
      }
    } catch (err) {
      showToast(err.response?.data?.message || "Erro detectando Steam local", "error");
    } finally {
      setDetectingSteamUser(false);
    }
  }

  // Testar Chave da Steam
  async function testSteamKey() {
    if (triggerHaptic) triggerHaptic(25);
    setTestingSteamKey(true);
    setSteamKeyTestResult(null);
    try {
      const res = await axios.post(`${api}/settings/test-steam`, {
        steamApiKey: form.steamApiKey,
        steamUserId: form.steamUserId,
      });
      setSteamKeyTestResult(res.data);
      if (res.data?.valid) {
        showToast("Chave da API Steam válida!", "success");
      } else {
        showToast(res.data?.message || "Chave da Steam inválida", "error");
      }
    } catch (err) {
      const msg = err.response?.data?.message || "Erro testando chave Steam";
      setSteamKeyTestResult({ valid: false, message: msg });
      showToast(msg, "error");
    } finally {
      setTestingSteamKey(false);
    }
  }

  // Sincronizar Conquistas de Todos os Jogos
  async function syncAllAchievements() {
    if (triggerHaptic) triggerHaptic(30);
    setSyncingAllAchievements(true);
    try {
      const res = await axios.post(`${api}/steam/sync-all-achievements`);
      if (res.data?.success) {
        showToast(res.data.message || "Conquistas sincronizadas com sucesso!", "success");
        if (onReloadGames) onReloadGames();
      } else {
        showToast(res.data?.message || "Falha na sincronização", "error");
      }
    } catch (err) {
      showToast(err.response?.data?.message || "Erro ao sincronizar conquistas", "error");
    } finally {
      setSyncingAllAchievements(false);
    }
  }

  // Validar pasta
  async function validateFolder(pathOverride) {
    if (triggerHaptic) triggerHaptic(20);
    setValidatingFolder(true);
    try {
      const folderToTest = pathOverride !== undefined ? pathOverride : form.gameFolder;
      const res = await axios.post(`${api}/settings/validate-folder`, { gameFolder: folderToTest });
      setFolderValidation(res.data);
      if (res.data?.valid) {
        showToast(`${res.data.message}`, "success");
      } else {
        showToast(res.data?.message || "Pasta inválida", "warning");
      }
    } catch (err) {
      showToast(err.response?.data?.message || "Erro ao validar diretório", "error");
    } finally {
      setValidatingFolder(false);
    }
  }

  // Testar SteamGridDB
  async function testGridKey() {
    if (triggerHaptic) triggerHaptic(25);
    setTestingGridKey(true);
    setGridKeyTestResult(null);
    try {
      const res = await axios.post(`${api}/settings/test-steamgriddb`, {
        steamGridDbKey: form.steamGridDbKey,
      });
      setGridKeyTestResult(res.data);
      if (res.data?.valid) {
        showToast("Chave SteamGridDB válida!", "success");
      } else {
        showToast(res.data?.message || "Chave inválida", "error");
      }
    } catch (err) {
      const msg = err.response?.data?.message || "Erro ao testar SteamGridDB";
      setGridKeyTestResult({ valid: false, message: msg });
      showToast(msg, "error");
    } finally {
      setTestingGridKey(false);
    }
  }

  // Supabase status & sync
  async function checkSupabaseStatus() {
    try {
      setSupabaseLoading(true);
      const res = await axios.get(`${api}/supabase/status`);
      if (res.data?.success) setSupabaseStatus(res.data);
    } catch (err) {
      console.warn("Erro ao checar Supabase:", err);
    } finally {
      setSupabaseLoading(false);
    }
  }

  async function triggerSupabasePush() {
    if (triggerHaptic) triggerHaptic(25);
    setSupabaseSyncing(true);
    try {
      const res = await axios.post(`${api}/supabase/push`);
      if (res.data?.success) {
        const achCount = res.data.achievementsSynced ?? 0;
        showToast(
          `Enviado ao Supabase (${res.data.gamesSynced || 0} jogos, ${achCount} conquistas)!`,
          "success"
        );
        checkSupabaseStatus();
      } else {
        showToast(res.data?.message || "Falha ao enviar", "error");
      }
    } catch (err) {
      showToast(err.response?.data?.message || "Erro conectando com Supabase", "error");
    } finally {
      setSupabaseSyncing(false);
    }
  }

  async function triggerSupabasePull(mode = "merge") {
    if (triggerHaptic) triggerHaptic(25);
    setSupabaseSyncing(true);
    try {
      const res = await axios.post(`${api}/supabase/pull`, { mode });
      if (res.data?.success) {
        const achCount = res.data.stats?.importedAchievements ?? 0;
        showToast(
          `Dados e conquistas (${achCount}) restaurados da nuvem!`,
          "success"
        );
        checkSupabaseStatus();
        if (onReloadGames) onReloadGames();
      } else {
        showToast(res.data?.message || "Falha ao restaurar", "error");
      }
    } catch (err) {
      showToast(err.response?.data?.message || "Erro baixando do Supabase", "error");
    } finally {
      setSupabaseSyncing(false);
    }
  }

  async function copyCloudSavesSql() {
    if (triggerHaptic) triggerHaptic(20);
    try {
      const res = await axios.get(`${api}/supabase/saves-setup`);
      if (res.data?.sql) {
        await navigator.clipboard.writeText(res.data.sql);
        showToast("Script SQL de Cloud Saves copiado! Cole no SQL Editor do Supabase.", "success");
      }
    } catch (err) {
      showToast(err.response?.data?.message || "Erro ao obter script SQL", "error");
    }
  }

  async function triggerBackupAllSaves() {
    if (triggerHaptic) triggerHaptic(30);
    setBackingUpAllSaves(true);
    try {
      const res = await axios.post(`${api}/saves/backup-all`);
      if (res.data?.success) {
        const { backedUp = 0, skippedUnchanged = 0 } = res.data;
        showToast(
          `Cloud Saves: ${backedUp} enviado(s), ${skippedUnchanged} já atualizado(s)!`,
          "success"
        );
        checkSupabaseStatus();
        if (onReloadGames) onReloadGames();
      }
    } catch (err) {
      showToast(
        err.response?.data?.message || "Falha ao executar backup em lote dos saves",
        "error"
      );
    } finally {
      setBackingUpAllSaves(false);
    }
  }

  // Salvar tudo
  async function handleSave(e) {
    if (e) e.preventDefault();
    if (triggerHaptic) triggerHaptic(35);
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
        showToast(res.data.message || "Configurações salvas com sucesso!", "success");
        if (onReloadGames) onReloadGames();

        // Atualiza os metadados locais de segredos
        if (res.data.env) {
          const env = res.data.env;
          setSecretsMeta((prev) => ({
            ...prev,
            hasSteamApiKey: Boolean(env.hasSteamApiKey),
            steamApiKeyHint: env.steamApiKeyHint || prev.steamApiKeyHint,
            steamUserId: env.steamUserId || prev.steamUserId,
            hasSteamGridDbKey: Boolean(env.hasSteamGridDbKey),
            steamGridDbKeyHint: env.steamGridDbKeyHint || prev.steamGridDbKeyHint,
            hasSupabaseKey: Boolean(env.hasSupabaseKey),
            supabaseKeyHint: env.supabaseKeyHint || prev.supabaseKeyHint,
            hasSupabasePassword: Boolean(env.hasSupabasePassword),
            hasApiToken: Boolean(env.hasApiToken),
            apiTokenHint: env.apiTokenHint || prev.apiTokenHint,
          }));
        }

        // Limpa campos sensíveis do form
        setForm((prev) => ({
          ...prev,
          steamApiKey: "",
          steamGridDbKey: "",
          supabaseKey: "",
          supabasePassword: "",
          apiToken: "",
        }));

        if (res.data.folderStatus) setFolderValidation(res.data.folderStatus);
      }
    } catch (err) {
      console.error("Erro salvando:", err);
      showToast(err.response?.data?.message || "Erro ao salvar configurações", "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="settings-page-wrapper">
      {/* Cabeçalho Padronizado */}
      <header className="settings-page-header">
        <div className="settings-header-left">
          <div className="page-header__title-row">
            <Settings size={20} className="page-header__icon page-header__icon--nav" aria-hidden="true" />
            <h2 className="page-title">Configurações</h2>
          </div>
          <p className="page-subtitle">
            Integrações, rede local, biblioteca, nuvem e automação do GameLauncher
          </p>
        </div>

        <div className="settings-header-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onBack}
            aria-label="Voltar para a biblioteca"
          >
            <ArrowLeft size={16} />
            <span>Biblioteca</span>
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleSave}
            disabled={saving}
          >
            {saving ? <Loader2 size={16} className="spin" /> : <Save size={16} />}
            <span>{saving ? "Salvando..." : "Salvar"}</span>
          </button>
        </div>
      </header>

      {/* Navegação por Abas Horizontal Compacta */}
      <nav className="settings-tabs-strip" role="tablist" aria-label="Categorias de configurações">
        {SETTINGS_TABS.map(({ id, label, Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`settings-tab-pill${active ? " is-active" : ""}`}
              onClick={() => setActiveTab(id)}
            >
              <Icon size={16} aria-hidden="true" />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      {/* Conteúdo Principal */}
      <div className="settings-page-content">
        {loading ? (
          <div className="settings-loading-card">
            <Loader2 size={20} className="spin" />
            <span>Carregando configurações...</span>
          </div>
        ) : (
          <form onSubmit={handleSave} className="settings-form">
            {/* ABA 1: STEAM & CONQUISTAS */}
            {activeTab === "steam" && (
              <div className="settings-cards-grid">
                <section className="settings-section-card">
                  <div className="section-card-header">
                    <div className="section-card-title-row">
                      <Gamepad2 size={17} className="section-icon section-icon--nav" aria-hidden="true" />
                      <h3>Credenciais Steam Web API</h3>
                    </div>
                    <p>
                      Importe conquistas oficiais, ícones e status de desbloqueio da sua conta Steam.
                    </p>
                  </div>

                  <div className="settings-info-box">
                    <Info size={16} className="info-icon" aria-hidden="true" />
                    <div>
                      <strong>Perfil público necessário:</strong> Informe sua{" "}
                      <strong>Steam Web API Key</strong> gratuita e mantenha os detalhes de jogos
                      definidos como <strong>Públicos</strong> na Steam.
                    </div>
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="steamApiKey">
                      Chave da Steam Web API (STEAM_API_KEY)
                    </label>
                    <div className="input-with-actions">
                      <input
                        id="steamApiKey"
                        type={showSteamKey ? "text" : "password"}
                        className="form-control"
                        placeholder={
                          secretsMeta.hasSteamApiKey
                            ? `Salva: ${secretsMeta.steamApiKeyHint} (digite para alterar)`
                            : "Cole sua chave da Steam Web API..."
                        }
                        value={form.steamApiKey}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, steamApiKey: e.target.value }))
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-secondary btn-icon-only"
                        onClick={() => setShowSteamKey(!showSteamKey)}
                        title={showSteamKey ? "Ocultar chave" : "Mostrar chave"}
                        aria-label={showSteamKey ? "Ocultar chave" : "Mostrar chave"}
                      >
                        {showSteamKey ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                      <button
                        type="button"
                        className="btn btn-nav-soft"
                        onClick={testSteamKey}
                        disabled={testingSteamKey}
                      >
                        {testingSteamKey ? "Testando..." : "Testar"}
                      </button>
                    </div>

                    <div className="form-help-row">
                      <span className="form-help">
                        Obtenha em:{" "}
                        <a
                          href="https://steamcommunity.com/dev/apikey"
                          target="_blank"
                          rel="noreferrer"
                          className="settings-link"
                        >
                          steamcommunity.com/dev/apikey <ExternalLink size={11} />
                        </a>
                      </span>
                      {secretsMeta.hasSteamApiKey && (
                        <span className="badge-status success">
                          <Check size={12} /> Configurada
                        </span>
                      )}
                    </div>

                    {steamKeyTestResult && (
                      <div
                        className={`test-result-box ${
                          steamKeyTestResult.valid ? "success" : "error"
                        }`}
                      >
                        {steamKeyTestResult.valid ? <Check size={15} /> : <X size={15} />}
                        <div>
                          <strong>{steamKeyTestResult.message}</strong>
                          {steamKeyTestResult.playerCheck && (
                            <p className="test-result-sub">
                              {steamKeyTestResult.playerCheck.message}
                            </p>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </section>

                <section className="settings-section-card">
                  <div className="section-card-header">
                    <div className="section-card-title-row">
                      <Trophy size={17} className="section-icon section-icon--audio" aria-hidden="true" />
                      <h3>Identificação & Sincronização</h3>
                    </div>
                    <p>Vincule seu SteamID64 e atualize troféus de toda a biblioteca.</p>
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="steamUserId">
                      SteamID64 do Jogador (STEAM_USER_ID)
                    </label>
                    <div className="input-with-actions">
                      <input
                        id="steamUserId"
                        type="text"
                        className="form-control"
                        placeholder="Ex: 76561198230860248"
                        value={form.steamUserId}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, steamUserId: e.target.value }))
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={detectSteamLocal}
                        disabled={detectingSteamUser}
                        title="Detecta a instalação da Steam e usuário ativo no seu computador"
                      >
                        {detectingSteamUser ? (
                          <Loader2 size={15} className="spin" />
                        ) : (
                          <Search size={15} />
                        )}
                        <span>{detectingSteamUser ? "Buscando..." : "Detectar"}</span>
                      </button>
                    </div>

                    {detectedSteamData && (
                      <div className="steam-detected-box">
                        <small>
                          Steam em <code>{detectedSteamData.steamPath || "Caminho padrão"}</code>
                          {detectedSteamData.accountId && (
                            <>
                              {" · "}Conta ativa: <strong>{detectedSteamData.accountId}</strong>
                            </>
                          )}
                        </small>
                      </div>
                    )}
                  </div>

                  <div className="settings-divider" />

                  <div className="settings-action-block">
                    <div>
                      <strong>Sincronização em Massa de Conquistas</strong>
                      <p>
                        Percorre todos os jogos vinculados à Steam e atualiza o banco local.
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={syncAllAchievements}
                      disabled={
                        syncingAllAchievements ||
                        (!secretsMeta.hasSteamApiKey && !form.steamApiKey)
                      }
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
                </section>
              </div>
            )}

            {/* ABA 2: BIBLIOTECA & CAPAS */}
            {activeTab === "games" && (
              <div className="settings-cards-grid">
                <section className="settings-section-card">
                  <div className="section-card-header">
                    <div className="section-card-title-row">
                      <FolderOpen size={17} className="section-icon section-icon--nav" aria-hidden="true" />
                      <h3>Diretório de Jogos</h3>
                    </div>
                    <p>Defina a pasta raiz monitorada para atalhos Steam e jogos locais.</p>
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="gameFolder">
                      Diretório Raiz (GAME_FOLDER)
                    </label>
                    <div className="input-with-actions">
                      <input
                        id="gameFolder"
                        type="text"
                        className="form-control"
                        placeholder="Ex: C:\Jogos ou D:\SteamLibrary\steamapps\common"
                        value={form.gameFolder}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, gameFolder: e.target.value }))
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-nav-soft"
                        onClick={() => validateFolder()}
                        disabled={validatingFolder}
                      >
                        {validatingFolder ? "Validando..." : "Testar"}
                      </button>
                    </div>

                    {folderValidation && (
                      <div
                        className={`folder-status-box ${
                          folderValidation.valid ? "valid" : "invalid"
                        }`}
                      >
                        <div className="folder-status-head">
                          {folderValidation.valid ? (
                            <Check size={15} />
                          ) : (
                            <AlertTriangle size={15} />
                          )}
                          <strong>
                            {folderValidation.valid ? "Pasta Válida" : "Pasta Não Encontrada"}
                          </strong>
                        </div>
                        <p>{folderValidation.message}</p>
                        {folderValidation.gameCount !== undefined && (
                          <small>Jogos encontrados: {folderValidation.gameCount}</small>
                        )}
                      </div>
                    )}
                  </div>
                </section>

                <section className="settings-section-card">
                  <div className="section-card-header">
                    <div className="section-card-title-row">
                      <HardDrive size={17} className="section-icon section-icon--input" aria-hidden="true" />
                      <h3>Capas (SteamGridDB)</h3>
                    </div>
                    <p>Busca automática de pôsteres em alta resolução para sua biblioteca.</p>
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="steamGridDbKey">
                      Chave da API SteamGridDB
                    </label>
                    <div className="input-with-actions">
                      <input
                        id="steamGridDbKey"
                        type={showSteamGridKey ? "text" : "password"}
                        className="form-control"
                        placeholder={
                          secretsMeta.hasSteamGridDbKey
                            ? `Salva: ${secretsMeta.steamGridDbKeyHint} (digite para alterar)`
                            : "Cole sua chave do SteamGridDB..."
                        }
                        value={form.steamGridDbKey}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, steamGridDbKey: e.target.value }))
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-secondary btn-icon-only"
                        onClick={() => setShowSteamGridKey(!showSteamGridKey)}
                        title={showSteamGridKey ? "Ocultar chave" : "Mostrar chave"}
                        aria-label={showSteamGridKey ? "Ocultar chave" : "Mostrar chave"}
                      >
                        {showSteamGridKey ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                      <button
                        type="button"
                        className="btn btn-nav-soft"
                        onClick={testGridKey}
                        disabled={testingGridKey}
                      >
                        {testingGridKey ? "Testando..." : "Testar"}
                      </button>
                    </div>

                    <div className="form-help-row">
                      <span className="form-help">
                        Gere em:{" "}
                        <a
                          href="https://www.steamgriddb.com/profile/preferences/api"
                          target="_blank"
                          rel="noreferrer"
                          className="settings-link"
                        >
                          steamgriddb.com/profile/preferences/api <ExternalLink size={11} />
                        </a>
                      </span>
                      {secretsMeta.hasSteamGridDbKey && (
                        <span className="badge-status success">
                          <Check size={12} /> Configurada
                        </span>
                      )}
                    </div>

                    {gridKeyTestResult && (
                      <div
                        className={`test-result-box ${
                          gridKeyTestResult.valid ? "success" : "error"
                        }`}
                      >
                        {gridKeyTestResult.valid ? <Check size={15} /> : <X size={15} />}
                        <strong>{gridKeyTestResult.message}</strong>
                      </div>
                    )}
                  </div>
                </section>
              </div>
            )}

            {/* ABA 3: REDE & SERVIDOR */}
            {activeTab === "network" && (
              <div className="settings-cards-grid">
                <section className="settings-section-card">
                  <div className="section-card-header">
                    <div className="section-card-title-row">
                      <Globe size={17} className="section-icon section-icon--nav" aria-hidden="true" />
                      <h3>Endereço & Portas</h3>
                    </div>
                    <p>Configure IP e portas para acessar de outros dispositivos na rede.</p>
                  </div>

                  {onOpenConnection && (
                    <div className="settings-info-box settings-info-box--split">
                      <div className="settings-info-box__body">
                        <Wifi size={16} className="info-icon" aria-hidden="true" />
                        <div>
                          <strong>
                            {isNativeApp()
                              ? "Aplicativo Android — Pareamento:"
                              : "Conexão deste Dispositivo:"}
                          </strong>{" "}
                          <code>{getServerConfig().apiBase || "não configurado"}</code>
                          {" · "}WoL MAC:{" "}
                          <code>{getWolConfig().mac || "automático"}</code>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={onOpenConnection}
                      >
                        Alterar IP / Token
                      </button>
                    </div>
                  )}

                  <div className="form-group">
                    <label className="form-label" htmlFor="serverIp">
                      IP na Rede Local (SERVER_IP)
                    </label>
                    <input
                      id="serverIp"
                      type="text"
                      className="form-control"
                      placeholder="Ex: 192.168.1.100"
                      value={form.serverIp}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, serverIp: e.target.value }))
                      }
                    />

                    {networkInterfaces.length > 0 && (
                      <div className="ip-suggestions-list">
                        <small>IPs detectados no computador:</small>
                        <div className="suggestion-chips">
                          {networkInterfaces.map((iface) => (
                            <button
                              key={iface.address}
                              type="button"
                              className="suggestion-chip"
                              onClick={() =>
                                setForm((prev) => ({
                                  ...prev,
                                  serverIp: iface.address,
                                  targetMac:
                                    prev.targetMac ||
                                    (!iface.isVirtual && iface.mac ? iface.mac : ""),
                                }))
                              }
                              title={`Usar ${iface.address} (${iface.name})`}
                            >
                              {iface.address} <span className="chip-name">({iface.name})</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="form-row-inner">
                    <div className="form-group">
                      <label className="form-label" htmlFor="port">
                        Porta da API (PORT)
                      </label>
                      <input
                        id="port"
                        type="number"
                        className="form-control"
                        value={form.port}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            port: parseInt(e.target.value, 10) || 3060,
                          }))
                        }
                      />
                    </div>

                    <div className="form-group">
                      <label className="form-label" htmlFor="frontendPort">
                        Porta Web (FRONTEND_PORT)
                      </label>
                      <input
                        id="frontendPort"
                        type="number"
                        className="form-control"
                        value={form.frontendPort}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            frontendPort: parseInt(e.target.value, 10) || 8060,
                          }))
                        }
                      />
                    </div>
                  </div>
                </section>

                <section className="settings-section-card">
                  <div className="section-card-header">
                    <div className="section-card-title-row">
                      <Wifi size={17} className="section-icon section-icon--play" aria-hidden="true" />
                      <h3>Wake-on-LAN & Segurança</h3>
                    </div>
                    <p>Endereço MAC físico para ligar o PC desligado e Bearer Token da API.</p>
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="targetMac">
                      Endereço MAC Wake-on-LAN (TARGET_MAC)
                    </label>
                    <input
                      id="targetMac"
                      type="text"
                      className="form-control"
                      placeholder="Automático pela placa física (ex: D8:BB:C1:12:34:56)"
                      value={form.targetMac}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          targetMac: formatMacInput(e.target.value),
                        }))
                      }
                      autoCapitalize="characters"
                      spellCheck={false}
                    />
                    <span className="form-help">
                      Memorizado pelo app para enviar Magic Packet UDP via Wi-Fi e ligar o PC.
                    </span>

                    {networkInterfaces.some((iface) => iface.mac && !iface.isVirtual) && (
                      <div className="ip-suggestions-list">
                        <small>Placas físicas detectadas:</small>
                        <div className="suggestion-chips">
                          {networkInterfaces
                            .filter((iface) => iface.mac && !iface.isVirtual)
                            .map((iface) => (
                              <button
                                key={`${iface.name}-${iface.mac}`}
                                type="button"
                                className="suggestion-chip"
                                onClick={() =>
                                  setForm((prev) => ({ ...prev, targetMac: iface.mac }))
                                }
                                title={`Usar MAC ${iface.mac} (${iface.name} — ${iface.address})`}
                              >
                                {iface.mac} <span className="chip-name">({iface.name})</span>
                              </button>
                            ))}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="settings-divider" />

                  <div className="form-group">
                    <label className="form-label" htmlFor="apiToken">
                      Token de Segurança (API_TOKEN)
                    </label>
                    <div className="input-with-actions">
                      <input
                        id="apiToken"
                        type={showApiToken ? "text" : "password"}
                        className="form-control"
                        placeholder={
                          secretsMeta.hasApiToken
                            ? `Ativo: ${secretsMeta.apiTokenHint} (vazio para manter)`
                            : "Token gerado automaticamente"
                        }
                        value={form.apiToken}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, apiToken: e.target.value }))
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-secondary btn-icon-only"
                        onClick={() => setShowApiToken(!showApiToken)}
                        title={showApiToken ? "Ocultar token" : "Mostrar token"}
                        aria-label={showApiToken ? "Ocultar token" : "Mostrar token"}
                      >
                        {showApiToken ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                    <span className="form-help">
                      Protege comandos críticos como iniciar jogos, controle remoto e energia.
                    </span>
                  </div>
                </section>
              </div>
            )}

            {/* ABA 4: SUPABASE CLOUD */}
            {activeTab === "supabase" && (
              <div className="settings-cards-grid">
                <section className="settings-section-card">
                  <div className="section-card-header">
                    <div className="section-card-title-row">
                      <Cloud size={17} className="section-icon section-icon--nav" aria-hidden="true" />
                      <h3>Conexão Supabase</h3>
                    </div>
                    <p>Sincronize tempo de jogo, conquistas e sessões na nuvem.</p>
                  </div>

                  {supabaseStatus && (
                    <div
                      className={`supabase-status-pill ${
                        supabaseStatus.connected ? "connected" : "disconnected"
                      }`}
                    >
                      <span className="status-indicator-dot" />
                      <div>
                        <strong>
                          {supabaseStatus.connected
                            ? "Supabase Conectado"
                            : "Supabase Não Conectado ou Pendente"}
                        </strong>
                        {supabaseStatus.error && <p>{supabaseStatus.error}</p>}
                      </div>
                    </div>
                  )}

                  <div className="form-group">
                    <label className="form-label" htmlFor="supabaseUrl">
                      URL do Projeto (SUPABASE_URL)
                    </label>
                    <input
                      id="supabaseUrl"
                      type="text"
                      className="form-control"
                      placeholder="https://xyzcompany.supabase.co"
                      value={form.supabaseUrl}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, supabaseUrl: e.target.value }))
                      }
                    />
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="supabaseKey">
                      Chave Anon/Public (SUPABASE_KEY)
                    </label>
                    <div className="input-with-actions">
                      <input
                        id="supabaseKey"
                        type={showSupabaseKey ? "text" : "password"}
                        className="form-control"
                        placeholder={
                          secretsMeta.hasSupabaseKey
                            ? `Salva: ${secretsMeta.supabaseKeyHint}`
                            : "Cole sua chave anon/public..."
                        }
                        value={form.supabaseKey}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, supabaseKey: e.target.value }))
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-secondary btn-icon-only"
                        onClick={() => setShowSupabaseKey(!showSupabaseKey)}
                        title={showSupabaseKey ? "Ocultar" : "Mostrar"}
                        aria-label={showSupabaseKey ? "Ocultar" : "Mostrar"}
                      >
                        {showSupabaseKey ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                  </div>

                  <div className="form-row-inner">
                    <div className="form-group">
                      <label className="form-label" htmlFor="supabaseEmail">
                        E-mail (Opcional)
                      </label>
                      <input
                        id="supabaseEmail"
                        type="email"
                        className="form-control"
                        placeholder="usuario@email.com"
                        value={form.supabaseEmail}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, supabaseEmail: e.target.value }))
                        }
                      />
                    </div>

                    <div className="form-group">
                      <label className="form-label" htmlFor="supabasePassword">
                        Senha (Opcional)
                      </label>
                      <div className="input-with-actions">
                        <input
                          id="supabasePassword"
                          type={showSupabasePassword ? "text" : "password"}
                          className="form-control"
                          placeholder={
                            secretsMeta.hasSupabasePassword ? "•••••••• (Salva)" : "Senha..."
                          }
                          value={form.supabasePassword}
                          onChange={(e) =>
                            setForm((prev) => ({ ...prev, supabasePassword: e.target.value }))
                          }
                        />
                        <button
                          type="button"
                          className="btn btn-secondary btn-icon-only"
                          onClick={() => setShowSupabasePassword(!showSupabasePassword)}
                          title={showSupabasePassword ? "Ocultar" : "Mostrar"}
                          aria-label={showSupabasePassword ? "Ocultar" : "Mostrar"}
                        >
                          {showSupabasePassword ? <EyeOff size={16} /> : <Eye size={16} />}
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="supabase-actions-row">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={triggerSupabasePush}
                      disabled={supabaseSyncing}
                    >
                      <Upload size={15} />
                      <span>Enviar para Nuvem (Push)</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => triggerSupabasePull("merge")}
                      disabled={supabaseSyncing}
                    >
                      <Download size={15} />
                      <span>Mesclar da Nuvem (Pull)</span>
                    </button>
                  </div>
                </section>

                <section className="settings-section-card">
                  <div className="section-card-header">
                    <div className="section-card-title-row">
                      <HardDrive size={17} className="section-icon section-icon--play" aria-hidden="true" />
                      <h3>Cloud Saves (Jogos Não-Steam)</h3>
                    </div>
                    <p>
                      Compacta e envia saves de jogos locais e emuladores para o bucket privado{" "}
                      <code>game-saves</code> no Supabase Storage.
                    </p>
                  </div>

                  {supabaseStatus?.savesStorage && (
                    <div
                      className={`supabase-status-pill ${
                        supabaseStatus.savesStorage.ready ? "connected" : "disconnected"
                      }`}
                    >
                      <span className="status-indicator-dot" />
                      <div>
                        <strong>
                          {supabaseStatus.savesStorage.ready
                            ? "Bucket 'game-saves' Ativo e Pronto"
                            : "Configuração do Storage de Saves Pendente"}
                        </strong>
                        {supabaseStatus.savesStorage.error && (
                          <p>{supabaseStatus.savesStorage.error}</p>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="supabase-actions-row">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={triggerBackupAllSaves}
                      disabled={backingUpAllSaves || !supabaseStatus?.savesStorage?.ready}
                    >
                      {backingUpAllSaves ? (
                        <Loader2 size={15} className="spin" />
                      ) : (
                        <Upload size={15} />
                      )}
                      <span>
                        {backingUpAllSaves
                          ? "Enviando Saves…"
                          : "Backup de Todos os Saves"}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={copyCloudSavesSql}
                    >
                      <Copy size={15} />
                      <span>Copiar SQL do Bucket</span>
                    </button>
                  </div>
                </section>

                {isCloudAuthConfigured && (
                  <section className="settings-section-card">
                    <div className="section-card-header">
                      <div className="section-card-title-row">
                        <AlertTriangle size={17} className="section-icon section-icon--danger" aria-hidden="true" />
                        <h3>Conta & Privacidade</h3>
                      </div>
                      <p>
                        Você pode excluir permanentemente sua conta e todos os PCs, jogos e saves associados na nuvem.
                      </p>
                    </div>

                    <div className="settings-inline-actions">
                      <button
                        type="button"
                        className="btn btn-danger-soft"
                        onClick={async () => {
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
                        }}
                      >
                        <X size={15} />
                        <span>Excluir minha conta e dados</span>
                      </button>
                    </div>
                  </section>
                )}
              </div>
            )}

            {/* ABA 5: AUTOMAÇÃO & PROCESSOS */}
            {activeTab === "automation" && (
              <div className="settings-cards-grid">
                <section className="settings-section-card">
                  <div className="section-card-header">
                    <div className="section-card-title-row">
                      <Zap size={17} className="section-icon section-icon--audio" aria-hidden="true" />
                      <h3>Monitoramento & Backups</h3>
                    </div>
                    <p>Comportamento automático de detecção e proteção de saves.</p>
                  </div>

                  <div className="form-group-toggle">
                    <div>
                      <strong>Detecção Automática de Jogos</strong>
                      <p>
                        Contabiliza o tempo mesmo se o jogo for iniciado diretamente pela Steam,
                        Epic ou Explorer.
                      </p>
                    </div>
                    <label className="toggle-switch">
                      <input
                        type="checkbox"
                        checked={form.autoDetectGames}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, autoDetectGames: e.target.checked }))
                        }
                      />
                      <span className="toggle-slider" />
                    </label>
                  </div>

                  <div className="form-group-toggle">
                    <div>
                      <strong>Backup Automático de Saves ao Fechar</strong>
                      <p>
                        Envia saves não-Steam compactados para o Supabase quando houver novo
                        progresso.
                      </p>
                    </div>
                    <label className="toggle-switch">
                      <input
                        type="checkbox"
                        checked={form.autoBackupSaves}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, autoBackupSaves: e.target.checked }))
                        }
                      />
                      <span className="toggle-slider" />
                    </label>
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="maxSaveBackupsPerGame">
                      Versões de Save Mantidas por Jogo
                    </label>
                    <input
                      id="maxSaveBackupsPerGame"
                      type="number"
                      min="1"
                      max="25"
                      className="form-control"
                      value={form.maxSaveBackupsPerGame}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          maxSaveBackupsPerGame: parseInt(e.target.value, 10) || 5,
                        }))
                      }
                    />
                    <span className="form-help">
                      Versões mais antigas são removidas automaticamente (padrão: 5).
                    </span>
                  </div>
                </section>

                <section className="settings-section-card">
                  <div className="section-card-header">
                    <div className="section-card-title-row">
                      <Upload size={17} className="section-icon section-icon--input" aria-hidden="true" />
                      <h3>Transferência de Arquivos (Celular → PC)</h3>
                    </div>
                    <p>Defina em qual pasta do servidor os arquivos enviados pelo celular serão salvos.</p>
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="uploadFolder">
                      Pasta de Destino no Servidor
                    </label>
                    <input
                      id="uploadFolder"
                      type="text"
                      className="form-control"
                      placeholder="Ex: C:\Users\SeuUsuario\Downloads\GameLauncher"
                      value={form.uploadFolder}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          uploadFolder: e.target.value,
                        }))
                      }
                    />
                    <span className="form-help">
                      Deixe em branco para usar o padrão (Downloads\GameLauncher). A pasta é criada automaticamente se não existir.
                    </span>
                  </div>
                </section>

                <section className="settings-section-card">
                  <div className="section-card-header">
                    <div className="section-card-title-row">
                      <Settings size={17} className="section-icon section-icon--input" aria-hidden="true" />
                      <h3>Controle & Processos</h3>
                    </div>
                    <p>Sensibilidade do touchpad, passo de volume e fechamento de jogos.</p>
                  </div>

                  <div className="form-row-inner">
                    <div className="form-group">
                      <label className="form-label" htmlFor="monitorInterval">
                        Intervalo do Monitor (s)
                      </label>
                      <input
                        id="monitorInterval"
                        type="number"
                        min="2"
                        max="60"
                        className="form-control"
                        value={form.monitorIntervalSec}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            monitorIntervalSec: parseInt(e.target.value, 10) || 8,
                          }))
                        }
                      />
                      <span className="form-help">Recomendado: 8s.</span>
                    </div>

                    <div className="form-group">
                      <label className="form-label" htmlFor="volumeStep">
                        Passo de Volume (%)
                      </label>
                      <input
                        id="volumeStep"
                        type="number"
                        min="1"
                        max="20"
                        className="form-control"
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

                  <div className="form-group">
                    <label className="form-label" htmlFor="touchpadSensitivity">
                      Sensibilidade do Touchpad Virtual
                    </label>
                    <input
                      id="touchpadSensitivity"
                      type="number"
                      step="0.1"
                      min="0.5"
                      max="5.0"
                      className="form-control"
                      value={form.touchpadSensitivity}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          touchpadSensitivity: parseFloat(e.target.value) || 2.1,
                        }))
                      }
                    />
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="defaultCloseMode">
                      Método Padrão de Fechamento de Jogo
                    </label>
                    <select
                      id="defaultCloseMode"
                      className="form-control"
                      value={form.defaultCloseMode}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, defaultCloseMode: e.target.value }))
                      }
                    >
                      <option value="force">Forçar Encerramento Imediato (taskkill /F)</option>
                      <option value="soft">Fechamento Suave (WM_CLOSE / Alt+F4)</option>
                    </select>
                  </div>
                </section>

                {appUpdate && (
                  <section className="settings-section-card">
                    <div className="section-card-header">
                      <div className="section-card-title-row">
                        <Smartphone size={17} className="section-icon section-icon--play" aria-hidden="true" />
                        <h3>Atualizações do Aplicativo (APK)</h3>
                      </div>
                      <p>
                        Verifica automaticamente novas versões do APK no servidor e no GitHub
                        Releases com validação SHA-256.
                      </p>
                    </div>

                    <div
                      className={`supabase-status-pill ${
                        appUpdate.hasUpdate ? "disconnected" : "connected"
                      }`}
                    >
                      <span className="status-indicator-dot" />
                      <div>
                        <strong>
                          {appUpdate.hasUpdate
                            ? `Nova versão v${appUpdate.updateInfo?.latestVersion} disponível`
                            : `Versão instalada: v${appUpdate.installedVersion}`}
                        </strong>
                        <p>
                          {appUpdate.hasUpdate
                            ? `Versão atual: v${appUpdate.installedVersion} → v${appUpdate.updateInfo?.latestVersion}`
                            : appUpdate.lastCheckedAt
                              ? `Última verificação: ${new Date(appUpdate.lastCheckedAt).toLocaleString("pt-BR")}`
                              : "Toque em Buscar Atualizações para consultar agora."}
                        </p>
                      </div>
                    </div>

                    <div className="form-group-toggle">
                      <div>
                        <strong>Buscar Atualizações Automaticamente</strong>
                        <p>
                          Verifica silenciosamente ao abrir o APK e avisa quando uma nova versão
                          estiver pronta para instalar.
                        </p>
                      </div>
                      <label className="toggle-switch">
                        <input
                          type="checkbox"
                          checked={appUpdate.autoCheckEnabled}
                          onChange={(e) => appUpdate.toggleAutoCheck(e.target.checked)}
                        />
                        <span className="toggle-slider" />
                      </label>
                    </div>

                    <div className="supabase-actions-row">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={appUpdate.isBusy}
                        onClick={() => {
                          if (triggerHaptic?.tap) triggerHaptic.tap();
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
                            if (triggerHaptic?.tap) triggerHaptic.tap();
                            appUpdate.openSheet();
                          }}
                        >
                          <Download size={15} />
                          <span>Atualizar para v{appUpdate.updateInfo?.latestVersion}</span>
                        </button>
                      )}
                    </div>
                  </section>
                )}
              </div>
            )}

            {/* Barra Inferior de Confirmação */}
            <div className="settings-page-bottom-bar">
              <button type="button" className="btn btn-secondary" onClick={onBack}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? <Loader2 size={16} className="spin" /> : <Save size={16} />}
                <span>{saving ? "Salvando Alterações..." : "Salvar Todas as Configurações"}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
