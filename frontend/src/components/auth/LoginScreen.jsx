import React, { useState } from "react";
import { Loader2, ShieldCheck, Wifi } from "lucide-react";
import {
  isCloudAuthConfigured,
  signInWithGoogle,
  signInWithSteam,
} from "../../lib/supabaseCloud";
import { haptic } from "../../lib/haptics";
import "../../styles/login.css";
import BrandMark from "../brand/BrandMark";
import ProviderIcon from "./ProviderIcon";

export default function LoginScreen({ onSkipLocal }) {
  const [loadingProvider, setLoadingProvider] = useState("");
  const [error, setError] = useState("");

  async function handleGoogle() {
    haptic.select();
    setError("");
    setLoadingProvider("google");
    try {
      await signInWithGoogle();
      setTimeout(() => setLoadingProvider(""), 3500);
    } catch (err) {
      setError(err?.message || "Não foi possível iniciar o login com Google.");
      setLoadingProvider("");
    }
  }

  function handleSteam() {
    haptic.select();
    setError("");
    setLoadingProvider("steam");
    try {
      signInWithSteam();
      setTimeout(() => setLoadingProvider(""), 3500);
    } catch (err) {
      setError(err?.message || "Não foi possível iniciar o login com Steam.");
      setLoadingProvider("");
    }
  }

  return (
    <div className="login-screen">
      <div className="login-card">
        <div className="login-brand">
          <div className="login-brand__icon">
            <BrandMark size={56} title="SyncRemote PC" />
          </div>
          <h1 className="login-brand__title">SyncRemote PC</h1>
          <p className="login-brand__subtitle">
            Entre com sua conta Google ou Steam para vincular seu PC, sincronizar seus jogos, saves e conquistas em um perfil independente.
          </p>
        </div>

        <div className="login-actions">
          <button
            type="button"
            className="login-btn login-btn--google"
            onClick={handleGoogle}
            disabled={Boolean(loadingProvider)}
          >
            {loadingProvider === "google" ? (
              <Loader2 size={18} className="spin" />
            ) : (
              <ProviderIcon provider="google" />
            )}
            <span>Continuar com Google</span>
          </button>

          <button
            type="button"
            className="login-btn login-btn--steam"
            onClick={handleSteam}
            disabled={Boolean(loadingProvider)}
          >
            {loadingProvider === "steam" ? (
              <Loader2 size={18} className="spin" />
            ) : (
              <ProviderIcon provider="steam" />
            )}
            <span>Continuar com Steam</span>
          </button>
        </div>

        {error && (
          <div className="login-error" role="alert">
            {error}
          </div>
        )}

        {!isCloudAuthConfigured && (
          <div className="login-notice">
            <ShieldCheck size={15} aria-hidden="true" />
            <span>
              {import.meta.env.DEV ? (
                <>
                  Ambiente local: configure <code>VITE_SUPABASE_URL</code> e{" "}
                  <code>VITE_SUPABASE_ANON_KEY</code> para ativar o login na Cloud.
                </>
              ) : (
                "Login na Cloud indisponível no momento. Você ainda pode conectar pela rede local."
              )}
            </span>
          </div>
        )}

        {onSkipLocal && (
          <button
            type="button"
            className="login-local-link"
            onClick={() => {
              haptic.tap();
              onSkipLocal();
            }}
          >
            <Wifi size={14} />
            <span>Continuar apenas na rede local (LAN)</span>
          </button>
        )}
      </div>
    </div>
  );
}
