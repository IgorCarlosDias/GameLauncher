import { useCallback, useState } from "react";
import { errorMessage, gamesApi } from "../api";
import { haptic } from "../lib/haptics";
import { preloadGameCovers } from "../lib/imageCache";
import { fetchCloudSteamGames } from "../lib/supabaseCloud";

function mergeHostAndCloudGames(localGames, cloudGames) {
  const cloudByAppId = new Map();
  for (const cg of cloudGames || []) {
    const appId = String(cg?.steam_appid || "").trim();
    if (appId) cloudByAppId.set(appId, cg);
  }

  const matchedAppIds = new Set();
  const merged = (localGames || []).map((lg) => {
    const appId = String(lg?.steamId || "").trim();
    const cg = appId ? cloudByAppId.get(appId) : null;
    if (cg) {
      matchedAppIds.add(appId);
      return {
        ...lg,
        installedOnPc: true,
        cloudOnly: false,
        playTime: Math.max(Number(lg.playTime) || 0, Number(cg.playtime_seconds) || 0),
        playtime2Weeks: Number(cg.playtime_2weeks_seconds) || 0,
        isRecent: Boolean(cg.is_recent),
        cover: lg.cover || cg.cover_url || null,
      };
    }
    return { ...lg, installedOnPc: true, cloudOnly: false };
  });

  for (const cg of cloudGames || []) {
    const appId = String(cg?.steam_appid || "").trim();
    if (!appId || matchedAppIds.has(appId)) continue;
    merged.push({
      id: `steam-${appId}`,
      name: cg.name || `Steam ${appId}`,
      originalName: cg.name || `Steam ${appId}`,
      steamId: appId,
      extension: ".url",
      cover: cg.cover_url || cg.icon_url || null,
      playTime: Number(cg.playtime_seconds) || 0,
      playtime2Weeks: Number(cg.playtime_2weeks_seconds) || 0,
      isRecent: Boolean(cg.is_recent),
      lastPlayed: cg.last_played_at || null,
      favorite: false,
      installedOnPc: false,
      cloudOnly: true,
    });
  }

  return merged;
}

/** Catálogo de jogos: carga unificada (PC C# + biblioteca Steam na nuvem), rescan, favoritos e edição. */
export function useGameLibrary({ toast }) {
  const [games, setGames] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(
    async ({ notify = false } = {}) => {
      try {
        setError("");
        const [localResult, cloudGames] = await Promise.all([
          gamesApi.list().catch(() => null),
          fetchCloudSteamGames().catch(() => []),
        ]);

        if (localResult === null && (!cloudGames || cloudGames.length === 0)) {
          setError("Não foi possível conectar ao servidor GameLauncher no PC.");
          return;
        }

        const unified = mergeHostAndCloudGames(localResult || [], cloudGames || []);
        setGames(unified);
        preloadGameCovers(unified);
        if (notify) toast.show(`Biblioteca sincronizada: ${unified.length} jogos`, "success");
      } catch {
        setError("Não foi possível conectar ao servidor GameLauncher no PC.");
      } finally {
        setLoading(false);
      }
    },
    [toast]
  );

  const rescan = useCallback(async () => {
    haptic(30);
    setRefreshing(true);
    toast.show("Escaneando biblioteca…", "info");
    try {
      await gamesApi.rescan();
      await load({ notify: true });
    } catch {
      toast.show("Falha ao atualizar biblioteca", "error");
    } finally {
      setRefreshing(false);
    }
  }, [load, toast]);

  const toggleFavorite = useCallback(
    async (game) => {
      haptic.select();
      const setFavorite = (id, favorite) =>
        setGames((prev) => prev.map((g) => (g.id === id ? { ...g, favorite } : g)));

      setFavorite(game.id, !game.favorite); // otimista
      try {
        const res = await gamesApi.toggleFavorite(game.id);
        if (res?.success) {
          setFavorite(game.id, res.favorite);
          toast.show(res.favorite ? `${game.name} nos favoritos` : "Removido dos favoritos", "info");
        } else {
          setFavorite(game.id, game.favorite);
        }
      } catch {
        setFavorite(game.id, game.favorite);
        toast.show("Erro ao atualizar favorito", "error");
      }
    },
    [toast]
  );

  const updateGame = useCallback(
    async (id, payload) => {
      haptic.confirm();
      try {
        const res = await gamesApi.update(id, payload);
        if (!res?.success) throw new Error("update failed");
        toast.show("Jogo atualizado", "success");
        await load();
        return true;
      } catch (err) {
        toast.show(errorMessage(err, "Falha ao salvar alterações do jogo"), "error");
        return false;
      }
    },
    [load, toast]
  );

  return { games, loading, refreshing, error, load, rescan, toggleFavorite, updateGame };
}
