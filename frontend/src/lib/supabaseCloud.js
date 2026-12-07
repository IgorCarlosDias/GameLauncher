import { createClient } from "@supabase/supabase-js";
import { isNativeApp } from "../api";

const SUPABASE_URL = String(import.meta.env.VITE_SUPABASE_URL || "").trim().replace(/\/+$/, "");
const SUPABASE_ANON_KEY = String(import.meta.env.VITE_SUPABASE_ANON_KEY || "").trim();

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
    return "com.gamelauncher.app://auth/callback";
  }
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return "http://localhost:8060";
}

export async function signInWithGoogle() {
  if (!supabase) {
    throw new Error("Supabase Cloud não configurado (defina VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY).");
  }
  const { error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: getAuthRedirectUrl(),
    },
  });
  if (error) throw error;
}

export function signInWithSteam() {
  if (!SUPABASE_URL) {
    throw new Error("Supabase Cloud não configurado (defina VITE_SUPABASE_URL).");
  }
  const redirect = encodeURIComponent(getAuthRedirectUrl());
  const url = `${SUPABASE_URL}/functions/v1/auth-steam?action=start&redirect_to=${redirect}`;
  window.location.href = url;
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
  const { data, error } = await supabase
    .from("hosts")
    .select("id, hostname, lan_ip, tailscale_ip, port, mac_address, broadcast_ip, local_secret, app_version, last_seen_at")
    .order("last_seen_at", { ascending: false });
  if (error) throw error;
  return data || [];
}

export async function claimPairingCode(code) {
  if (!supabase) {
    throw new Error("Supabase Cloud não configurado.");
  }
  const clean = String(code || "").replace(/\D/g, "");
  if (clean.length !== 6) {
    throw new Error("Digite os 6 dígitos exibidos no PC.");
  }
  const { data, error } = await supabase.rpc("claim_host_pairing_code", {
    p_code: clean,
  });
  if (error) throw error;
  return data;
}

export async function deleteCloudAccount() {
  if (!supabase) {
    throw new Error("Supabase Cloud não configurado.");
  }
  const { error } = await supabase.rpc("delete_my_account");
  if (error) throw error;
  await supabase.auth.signOut();
}

export function isHostOnlineRecently(lastSeenAt, thresholdMs = 90 * 1000) {
  if (!lastSeenAt) return false;
  const diff = Date.now() - new Date(lastSeenAt).getTime();
  return Number.isFinite(diff) && diff >= 0 && diff <= thresholdMs;
}
