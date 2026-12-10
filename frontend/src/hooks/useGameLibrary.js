import { useCallback, useRef, useState } from "react";
import { errorMessage, gamesApi } from "../api";
import { haptic } from "../lib/haptics";
import { preloadGameCovers } from "../lib/imageCache";
import { fetchCloudSteamGames, fetchSteamGridDbCoversBatch } from "../lib/supabaseCloud";

const buildSteamCdnCover = (appId) =>
  appId ? `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/library_600x900_2x.jpg` : null;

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
      const steamCdn = buildSteamCdnCover(appId);
      return {
        ...lg,
        installedOnPc: true,
        cloudOnly: false,
        playTime: Math.max(Number(lg.playTime) || 0, Number(cg.playtime_seconds) || 0),
        steamPlayTimeSynced: true,
        playtime2Weeks: Number(cg.playtime_2weeks_seconds) || 0,
        isRecent: Boolean(cg.is_recent),
        localCover: lg.cover || null,
        steamCdnCover: steamCdn,
        cover: lg.cover || cg.cover_url || steamCdn,
      };
    }
    const localAppId = String(lg?.steamId || "").trim();
    return {
      ...lg,
      installedOnPc: true,
      cloudOnly: false,
      localCover: lg.cover || null,
      steamCdnCover: buildSteamCdnCover(localAppId),
    };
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
      steamPlayTimeSynced: true,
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
  const playtimeSyncInFlight = useRef(false);

  const load = useCallback(
    async function loadLibrary({ notify = false, fromPlaytimeSync = false } = {}) {
      try {
        setError("");
        const [localResult, cloudGames] = await Promise.all([
          gamesApi.list().catch(() => null),
          fetchCloudSteamGames().catch(() => []),
        ]);

        if (localResult === null && (!cloudGames || cloudGames.length === 0)) {
          setError("Não foi possível conectar ao SyncRemote PC no computador.");
          return;
        }

        const unified = mergeHostAndCloudGames(localResult || [], cloudGames || []);
        setGames(unified);
        preloadGameCovers(unified);

        // Tempo dos jogos locais na conta: o PC envia pendências e hidrata o que veio da nuvem.
        // Em segundo plano; só recarrega a lista se algo mudou (sem laço: a recarga não dispara outra).
        if (localResult !== null && !fromPlaytimeSync && !playtimeSyncInFlight.current) {
          playtimeSyncInFlight.current = true;
          gamesApi
            .syncPlaytime()
            .then((res) => {
              if (res?.changed > 0) return loadLibrary({ fromPlaytimeSync: true });
              return undefined;
            })
            .catch(() => {
              // Offline/PC antigo: a lista local continua valendo.
            })
            .finally(() => {
              playtimeSyncInFlight.current = false;
            });
        }

        // Enriquece capas em 600x900 via SteamGridDB centralizado no Supabase (em background, sem bloquear UI)
        (async () => {
          const batchSize = 25;
          for (let i = 0; i < unified.length; i += batchSize) {
            const slice = unified.slice(i, i + batchSize);
            const coverMap = await fetchSteamGridDbCoversBatch(slice);
            const entries = Object.entries(coverMap || {});
            if (entries.length === 0) continue;

            setGames((prev) =>
              prev.map((g) => {
                const hit = coverMap[String(g.id)];
                if (!hit?.coverUrl) return g;
                return {
                  ...g,
                  localCover: g.localCover ?? g.cover ?? null,
                  cover: hit.coverUrl,
                };
              })
            );
          }
        })();

        if (notify) toast.show(`Biblioteca sincronizada: ${unified.length} jogos`, "success");
      } catch {
        setError("Não foi possível conectar ao SyncRemote PC no computador.");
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
        // O host devolve o jogo gravado: confere se o tempo pedido foi persistido de fato.
        // Hosts anteriores à v1.42.1 ignoravam playTime e respondiam "success" (falha silenciosa).
        const requestedPlayTime = payload?.playTime;
        const savedPlayTime = res.game ? Number(res.game.playTime) : NaN;
        if (Number.isFinite(requestedPlayTime) && savedPlayTime !== requestedPlayTime) {
          toast.show(
            "O tempo jogado não foi gravado no PC. Atualize o SyncRemote PC no computador (v1.42.1 ou superior).",
            "error"
          );
          await load();
          return false;
        }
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
