import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, Lock, RefreshCw, Trophy, X } from "lucide-react";
import { fetchSteamAchievements } from "../../lib/supabaseCloud";

/**
 * Sheet de Conquistas Steam sob demanda via Edge Function central (`steam-proxy`).
 * Não usa nem solicita nenhuma chave de API da Steam do usuário.
 */
export default function SteamAchievementsSheet({ game, onClose }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [data, setData] = useState({ total: 0, unlocked: 0, achievements: [] });

  async function loadAchievements() {
    if (!game?.steamId) {
      setError("Este jogo não possui AppID da Steam vinculado.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await fetchSteamAchievements(game.steamId);
      if (res?.success) {
        setData({
          total: Number(res.total) || (res.achievements || []).length,
          unlocked: Number(res.unlocked) || 0,
          achievements: Array.isArray(res.achievements) ? res.achievements : [],
        });
      } else {
        setError(res?.error || "Conquistas indisponíveis para este jogo.");
      }
    } catch (err) {
      setError(err?.message || "Erro ao consultar conquistas na Cloud.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAchievements();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game?.steamId]);

  if (!game) return null;

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal-dialog achievements-modal" onClick={(e) => e.stopPropagation()}>
        <div className="achievements-header">
          <div className="achievements-game-info">
            <Trophy size={20} />
            <div>
              <h3>{game.name}</h3>
              <p>
                {data.total > 0
                  ? `${data.unlocked} de ${data.total} conquistas desbloqueadas`
                  : "Conquistas Steam (sincronização sob demanda)"}
              </p>
            </div>
          </div>
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <button type="button" className="btn btn-secondary" onClick={loadAchievements} disabled={loading}>
              <RefreshCw size={15} className={loading ? "spin" : ""} />
            </button>
            <button type="button" className="btn btn-secondary" onClick={onClose} aria-label="Fechar">
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="achievements-body" style={{ maxHeight: "60vh", overflowY: "auto", padding: "1rem" }}>
          {loading ? (
            <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", justifyContent: "center", padding: "2rem" }}>
              <Loader2 size={18} className="spin" />
              <span>Consultando conquistas na Steam…</span>
            </div>
          ) : error ? (
            <p style={{ opacity: 0.85, lineHeight: 1.5 }}>{error}</p>
          ) : data.achievements.length === 0 ? (
            <p style={{ opacity: 0.75 }}>Nenhuma conquista encontrada para este título.</p>
          ) : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "0.6rem" }}>
              {data.achievements.map((ach) => {
                const unlocked = Number(ach.achieved) === 1;
                return (
                  <li
                    key={ach.apiname}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "0.75rem",
                      padding: "0.65rem 0.75rem",
                      borderRadius: "10px",
                      background: unlocked ? "rgba(34, 197, 94, 0.1)" : "rgba(255, 255, 255, 0.04)",
                      border: "1px solid rgba(255, 255, 255, 0.08)",
                    }}
                  >
                    {unlocked ? <CheckCircle2 size={18} color="var(--sem-play)" /> : <Lock size={16} style={{ opacity: 0.5 }} />}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 600, fontSize: "0.9rem" }}>{ach.name || ach.apiname}</div>
                      {ach.description && (
                        <div style={{ fontSize: "0.78rem", opacity: 0.7 }}>{ach.description}</div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
