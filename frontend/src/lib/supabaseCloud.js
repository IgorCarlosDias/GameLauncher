import { createClient } from "@supabase/supabase-js";
import { isNativeApp } from "../api";
import { getDeviceInstallId, getDeviceName } from "./deviceIdentity";

const SUPABASE_URL = String(import.meta.env.VITE_SUPABASE_URL || "").trim().replace(/\/+$/, "");
const SUPABASE_ANON_KEY = String(import.meta.env.VITE_SUPABASE_ANON_KEY || "").trim();
const OAUTH_INTENT_KEY = "gl_oauth_return_intent";
const OAUTH_INTENT_TTL_MS = 10 * 60 * 1000;

export const isCloudAuthConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

export const supabase = isCloudAuthConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

export function getAuthRedirectUrl() {
  if (isNativeApp()) {
    return "com.gamelauncher.remote://auth/callback";
  }
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return "http://localhost:8060";
}

export function saveOAuthReturnIntent(intent) {
  try {
    window.localStorage.setItem(
      OAUTH_INTENT_KEY,
      JSON.stringify({ ...intent, ts: Date.now() })
    );
  } catch {
    // Silencioso
  }
}

export function peekOAuthReturnIntent() {
  try {
    const raw = window.localStorage.getItem(OAUTH_INTENT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.ts || Date.now() - parsed.ts > OAUTH_INTENT_TTL_MS) {
      window.localStorage.removeItem(OAUTH_INTENT_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function consumeOAuthReturnIntent() {
  const intent = peekOAuthReturnIntent();
  try {
    window.localStorage.removeItem(OAUTH_INTENT_KEY);
  } catch {
    // Silencioso
  }
  return intent;
}

export function clearOAuthReturnIntent() {
  try {
    window.localStorage.removeItem(OAUTH_INTENT_KEY);
  } catch {
    // Silencioso
  }
}

export function formatOAuthErrorMessage(rawCodeOrMsg, rawDescription = "") {
  const combined = `${rawCodeOrMsg || ""} ${rawDescription || ""}`.toLowerCase();
  if (combined.includes("manual_linking_disabled") || combined.includes("manual linking is disabled")) {
    return "A vinculação manual está desativada no Supabase. Ative 'Enable Manual Linking' em Authentication → Settings no painel do Supabase.";
  }
  if (combined.includes("identity_already_exists") || combined.includes("already linked")) {
    return "Esta conta Google já está vinculada a outro perfil SyncRemote PC.";
  }
  if (combined.includes("access_denied")) {
    return "Autorização cancelada na tela do Google.";
  }
  if (combined.includes("redirect_uri_mismatch")) {
    return "URI de redirecionamento não autorizada no Google Cloud Console.";
  }
  const cleanDesc = String(rawDescription || "").replace(/\+/g, " ").trim();
  const cleanMsg = String(rawCodeOrMsg || "").replace(/\+/g, " ").trim();
  return cleanDesc || cleanMsg || "Falha ao concluir autenticação com o Google.";
}

export function parseOAuthCallbackParams(urlStr) {
  if (!urlStr || typeof urlStr !== "string") return {};
  const result = {};
  const hashIdx = urlStr.indexOf("#");
  const queryIdx = urlStr.indexOf("?");

  const extract = (str) => {
    if (!str) return;
    const params = new URLSearchParams(str);
    for (const key of [
      "access_token",
      "refresh_token",
      "code",
      "error",
      "error_code",
      "error_description",
      "type",
    ]) {
      const val = params.get(key);
      if (val) result[key] = val;
    }
  };

  if (queryIdx >= 0) {
    const queryEnd = hashIdx > queryIdx ? hashIdx : urlStr.length;
    extract(urlStr.slice(queryIdx + 1, queryEnd));
  }
  if (hashIdx >= 0) {
    extract(urlStr.slice(hashIdx + 1));
  }

  if (result.error || result.error_code || result.error_description) {
    result.errorMessage = formatOAuthErrorMessage(
      result.error_code || result.error,
      result.error_description
    );
  }

  return result;
}

export function getGoogleIdentity(user) {
  if (!user) return null;
  const identities = Array.isArray(user.identities) ? user.identities : [];
  const found = identities.find((id) => id?.provider === "google");
  if (found) {
    return {
      id: found.id,
      provider: "google",
      email: found.identity_data?.email || user.email || "",
      name: found.identity_data?.full_name || found.identity_data?.name || "",
      avatar: found.identity_data?.avatar_url || found.identity_data?.picture || "",
    };
  }
  const appProviders = Array.isArray(user.app_metadata?.providers)
    ? user.app_metadata.providers
    : [];
  if (user.app_metadata?.provider === "google" || appProviders.includes("google")) {
    return {
      id: user.id,
      provider: "google",
      email: user.email || "",
      name: user.user_metadata?.full_name || user.user_metadata?.name || "",
      avatar: user.user_metadata?.avatar_url || "",
    };
  }
  return null;
}

function openExternalAuthUrl(url) {
  if (!url) {
    throw new Error("URL de autenticação não retornada pelo servidor.");
  }
  if (isNativeApp()) {
    // Em Android Capacitor, window.open/_blank dispara o navegador do sistema (Chrome)
    // evitando o bloqueio disallowed_useragent do Google em WebView embutida.
    const opened = window.open(url, "_blank", "noopener,noreferrer");
    if (!opened) {
      window.location.assign(url);
    }
    return;
  }
  window.location.assign(url);
}

export async function signInWithGoogle() {
  if (!supabase) {
    throw new Error(
      "Supabase Cloud não configurado (defina VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY)."
    );
  }
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: getAuthRedirectUrl(),
      skipBrowserRedirect: true,
    },
  });
  if (error) {
    throw new Error(formatOAuthErrorMessage(error.code || error.message, error.message));
  }
  if (!data?.url) {
    throw new Error("Não foi possível iniciar o login com o Google.");
  }
  openExternalAuthUrl(data.url);
}

export function signInWithSteam() {
  if (!SUPABASE_URL) {
    throw new Error("Serviço Cloud não configurado.");
  }
  const redirect = encodeURIComponent(getAuthRedirectUrl());
  const url = `${SUPABASE_URL}/functions/v1/auth-steam?action=start&redirect_to=${redirect}`;
  openExternalAuthUrl(url);
}

export async function refreshCloudUser() {
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getUser();
  if (error || !data?.user) return null;
  return data.user;
}

export async function linkGoogleAccount({ keepHost = true } = {}) {
  if (!supabase) {
    throw new Error("Serviço Cloud não configurado.");
  }

  const session = await getCloudSession();

  // Se o usuário estiver em Modo Local (sem sessão Supabase), inicia login com Google
  if (!session?.access_token) {
    saveOAuthReturnIntent({
      action: "signin_google",
      returnTab: "account",
      keepHost,
    });
    try {
      await signInWithGoogle();
      return { redirected: true, mode: "signin" };
    } catch (err) {
      clearOAuthReturnIntent();
      throw err;
    }
  }

  // Verifica no servidor se a conta Google já está vinculada a este perfil
  const freshUser = (await refreshCloudUser()) || session.user;
  const existingGoogle = getGoogleIdentity(freshUser);
  if (existingGoogle) {
    return { alreadyLinked: true, identity: existingGoogle };
  }

  saveOAuthReturnIntent({
    action: "link_google",
    returnTab: "account",
    keepHost,
  });

  const { data, error } = await supabase.auth.linkIdentity({
    provider: "google",
    options: {
      redirectTo: getAuthRedirectUrl(),
      skipBrowserRedirect: true,
    },
  });

  if (error) {
    clearOAuthReturnIntent();
    throw new Error(formatOAuthErrorMessage(error.code || error.message, error.message));
  }

  if (!data?.url) {
    clearOAuthReturnIntent();
    throw new Error("O serviço Cloud não retornou a URL de autorização do Google.");
  }

  openExternalAuthUrl(data.url);
  return { redirected: true, mode: "link" };
}

export async function linkSteamAccount({ keepHost = true } = {}) {
  if (!SUPABASE_URL) {
    throw new Error("Serviço Cloud não configurado.");
  }
  const session = await getCloudSession();
  if (!session?.access_token) {
    throw new Error("Entre na sua conta antes de vincular a Steam.");
  }
  // O token da sessão vai só no cabeçalho desta chamada; a URL da Steam leva um código de uso único
  const response = await fetch(`${SUPABASE_URL}/functions/v1/auth-steam?action=link_start`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      apikey: SUPABASE_ANON_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ redirect_to: getAuthRedirectUrl() }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data?.url) {
    throw new Error(data?.error || "Não foi possível iniciar a vinculação com a Steam.");
  }
  saveOAuthReturnIntent({
    action: "link_steam",
    returnTab: "steam",
    keepHost,
  });
  openExternalAuthUrl(data.url);
}

export async function signUpWithEmail({ name, email, password }) {
  if (!supabase) {
    throw new Error("Serviço Cloud não configurado.");
  }
  const cleanName = String(name || "").trim();
  const cleanEmail = String(email || "").trim();
  if (!cleanName) throw new Error("Informe seu nome.");
  if (!cleanEmail) throw new Error("Informe seu e-mail.");
  if (!password || password.length < 6) {
    throw new Error("A senha deve ter pelo menos 6 caracteres.");
  }

  const { data, error } = await supabase.auth.signUp({
    email: cleanEmail,
    password,
    options: {
      emailRedirectTo: getAuthRedirectUrl(),
      data: {
        full_name: cleanName,
        name: cleanName,
      },
    },
  });
  if (error) throw error;
  return data;
}

export async function signInWithEmail({ email, password }) {
  if (!supabase) {
    throw new Error("Serviço Cloud não configurado.");
  }
  const cleanEmail = String(email || "").trim();
  if (!cleanEmail || !password) {
    throw new Error("Informe e-mail e senha.");
  }
  const { data, error } = await supabase.auth.signInWithPassword({
    email: cleanEmail,
    password,
  });
  if (error) throw error;
  return data;
}

export async function getCloudSession() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data?.session || null;
}

export async function signOutCloud() {
  if (!supabase) return;
  await supabase.auth.signOut();
}

export async function listLinkedHosts() {
  if (!supabase) return [];
  // Nunca solicita local_secret/host_secret: segredos do host permanecem privados no servidor
  const base = "id, hostname, lan_ip, tailscale_ip, port, mac_address, broadcast_ip, app_version, last_seen_at";
  const query = (columns) =>
    supabase.from("hosts").select(columns).order("last_seen_at", { ascending: false });
  // tls_port/tls_spki_sha256 chegam com a migration 012; sem elas, o app segue em HTTP
  let { data, error } = await query(`${base}, tls_port, tls_spki_sha256`);
  if (error && (error.code === "42703" || /tls_/.test(error.message || ""))) {
    ({ data, error } = await query(base));
  }
  if (error) throw error;
  return data || [];
}

export async function claimPairingCode(code) {
  if (!supabase) {
    throw new Error("Serviço Cloud não configurado.");
  }
  const clean = String(code || "").replace(/\D/g, "");
  if (clean.length !== 6) {
    throw new Error("Digite os 6 dígitos exibidos no PC.");
  }
  // Nome do aparelho + ID de instalação: o PC mostra o nome na lista de aparelhos vinculados
  // e atualiza o mesmo registro se este celular parear de novo.
  const [deviceName, installId] = await Promise.all([getDeviceName(), getDeviceInstallId()]);
  let { data, error } = await supabase.rpc("claim_host_pairing_code", {
    p_code: clean,
    p_device_name: deviceName,
    p_device_install_id: installId,
  });
  // Banco ainda sem a migration 009: cai para a versão antiga (sem nome), sem impedir o pareamento
  if (error && (error.code === "PGRST202" || /could not find the function/i.test(error.message || ""))) {
    ({ data, error } = await supabase.rpc("claim_host_pairing_code", { p_code: clean }));
  }
  if (error) throw error;
  // A partir da migration 006 as falhas voltam como { success: false } (para registrar a tentativa)
  if (data && data.success === false) {
    const err = new Error(data.message || "Não foi possível vincular o código.");
    err.code = data.code;
    throw err;
  }
  return data;
}

export async function deleteCloudAccount() {
  if (!supabase) {
    throw new Error("Serviço Cloud não configurado.");
  }
  const { error } = await supabase.rpc("delete_my_account");
  if (error) throw error;
  await supabase.auth.signOut();
}

export async function getUserProfile() {
  if (!supabase) return null;
  const session = await getCloudSession();
  if (!session?.user?.id) return null;
  const { data } = await supabase
    .from("profiles")
    .select("user_id, display_name, avatar_url, steam_id64")
    .eq("user_id", session.user.id)
    .maybeSingle();
  return data || null;
}

async function callSteamProxy(body) {
  if (!supabase || !SUPABASE_URL) {
    throw new Error("Serviço Cloud não configurado.");
  }
  const session = await getCloudSession();
  if (!session?.access_token) {
    throw new Error("Faça login com Google ou Steam primeiro.");
  }
  const res = await fetch(`${SUPABASE_URL}/functions/v1/steam-proxy`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Erro HTTP ${res.status} no steam-proxy`);
  }
  return data;
}

export async function syncSteamProfile() {
  return callSteamProxy({ action: "profile" });
}

export async function syncSteamLibrary({ force = false } = {}) {
  return callSteamProxy({ action: "sync_library", force });
}

export async function fetchCloudSteamGames() {
  const client = getSupabaseClient();
  if (!client) return [];
  const session = await getCloudSession();
  if (!session?.user?.id) return [];
  const { data, error } = await client
    .from("games")
    .select("id, name, steam_appid, cover_url, icon_url, playtime_seconds, playtime_2weeks_seconds, is_recent, last_played_at")
    .eq("user_id", session.user.id)
    .neq("steam_appid", "")
    .order("playtime_seconds", { ascending: false });
  if (error || !Array.isArray(data)) return [];
  return data;
}

export async function fetchSteamOwnedGames() {
  return callSteamProxy({ action: "owned_games" });
}

export async function fetchSteamAchievements(appid) {
  return callSteamProxy({ action: "achievements", appid });
}

export async function fetchSteamGridDbCoversBatch(games = []) {
  if (!isCloudAuthConfigured || !Array.isArray(games) || games.length === 0) {
    return {};
  }
  const session = await getCloudSession();
  if (!session?.access_token) return {};

  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/covers-proxy`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({
        games: games.slice(0, 30).map((g) => ({
          id: g.id,
          name: g.name,
          steamId: g.steamId || "",
        })),
      }),
    });
    const data = await res.json().catch(() => ({}));
    return data?.success && data?.covers ? data.covers : {};
  } catch {
    return {};
  }
}

export function isHostOnlineRecently(lastSeenAt, thresholdMs = 15 * 60 * 1000) {
  if (!lastSeenAt) return false;
  const diff = Date.now() - new Date(lastSeenAt).getTime();
  return Number.isFinite(diff) && diff >= 0 && diff <= thresholdMs;
}
