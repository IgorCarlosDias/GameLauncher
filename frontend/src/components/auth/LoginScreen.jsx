import React, { useState } from "react";
import { Gamepad2, Loader2, ShieldCheck, Wifi } from "lucide-react";
import {
  isCloudAuthConfigured,
  signInWithGoogle,
  signInWithSteam,
} from "../../lib/supabaseCloud";
import { haptic } from "../../lib/haptics";
import "../../styles/login.css";
import BrandMark from "../brand/BrandMark";

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M12 10.2v3.9h5.4c-.2 1.3-1.5 3.8-5.4 3.8-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.4 14.6 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12S6.8 21.5 12 21.5c6.9 0 9.1-4.8 9.1-7.3 0-.5-.1-.9-.1-1.3H12z"
      />
    </svg>
  );
}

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
              <GoogleIcon />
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
              <Gamepad2 size={18} />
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
