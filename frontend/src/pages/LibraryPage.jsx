import React, { useState, useMemo } from "react";
import NowPlaying from "../components/library/NowPlaying";
import TelemetryCard from "../components/library/TelemetryCard";
import ContinueRail from "../components/library/ContinueRail";
import LibraryToolbar from "../components/library/LibraryToolbar";
import GameCard from "../components/library/GameCard";
import GameRow from "../components/library/GameRow";
import LibrarySkeleton from "../components/library/LibrarySkeleton";
import EmptyLibrary from "../components/library/EmptyLibrary";
import GameActionsSheet from "../components/library/GameActionsSheet";
import EditGameSheet from "../components/library/EditGameSheet";
import SaveManagerSheet from "../components/library/SaveManagerSheet";
import ConfirmDialog from "../components/ui/ConfirmDialog";

import { usePersistentState } from "../hooks/usePersistentState";

import { filterAndSortGames, countByFilter, getAvailableGenres, getRecentGames } from "../lib/games";

const FILTER_IDS = ["all", "fav", "steam", "local"];
const SORTS = ["default", "recent", "playtime", "az"];
const VIEWS = ["grid", "list"];
const isString = (v) => typeof v === "string";
const oneOf = (list) => (v) => list.includes(v);

export default function LibraryPage({
  view = "home",
  library,
  activeGamesManager,
  pcStatus,
  topPanel,
  actionsPanel,
  onOpenAchievements,
  onOpenStats,
  onOpenSupabaseSettings,
  onSoftClose,
}) {
  const { games, loading, refreshing, rescan, toggleFavorite, updateGame, load: reloadLibrary } = library;
  const { activeGames, launchingId, launch, close, dismiss } = activeGamesManager;
  const isHome = view === "home";
  const isGames = view === "games";

  // Filtros, Busca e Exibição
  // Persistidos no localStorage para não se perderem ao trocar de aba ou reabrir o app
  const [search, setSearch] = usePersistentState("gl_lib_search", "", isString);
  const [filter, setFilter] = usePersistentState("gl_lib_filter", "all", oneOf(FILTER_IDS));
  const [genre, setGenre] = usePersistentState("gl_lib_genre", "all", isString); // 'all' | nome do gênero
  const [sortBy, setSortBy] = usePersistentState("gl_lib_sort", "default", oneOf(SORTS));
  const [viewMode, setViewMode] = usePersistentState("gl_lib_view", "grid", oneOf(VIEWS));

  // Modais de Ações, Edição e Cloud Saves
  const [actionGame, setActionGame] = useState(null);
  const [editingGame, setEditingGame] = useState(null);
  const [savesGame, setSavesGame] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [forceKillTarget, setForceKillTarget] = useState(null);

  // Set de IDs dos jogos ativos para lookup O(1)
  const runningIds = useMemo(() => new Set(activeGames.map((g) => g.id)), [activeGames]);

  // Contagens para os chips e gêneros disponíveis
  const counts = useMemo(() => countByFilter(games), [games]);
  const genres = useMemo(() => getAvailableGenres(games), [games]);
  const activeGenre = useMemo(
    () => (genre !== "all" && !genres.some((g) => g.id === genre) ? "all" : genre),
    [genre, genres]
  );

  // Jogos filtrados e ordenados
  const displayedGames = useMemo(
    () => filterAndSortGames(games, { search, filter, genre: activeGenre, sortBy }),
    [games, search, filter, activeGenre, sortBy]
  );

  // Jogos recentes para o carrossel (apenas quando não há busca ativa)
  const recentGames = useMemo(() => {
    if (search.trim() || filter !== "all" || activeGenre !== "all") return [];
    return getRecentGames(games, 8);
  }, [games, search, filter, activeGenre]);

  // Tempo total acumulado da biblioteca
  const totalSeconds = useMemo(
    () => games.reduce((acc, g) => acc + (Number(g.playTime) || 0), 0),
    [games]
  );

  // Jogo atualmente em execução para o card de telemetria
  const currentSession = activeGames[0] || null;

  async function handleSaveEdit(id, payload) {
    setSavingEdit(true);
    const ok = await updateGame(id, payload);
    setSavingEdit(false);
    if (ok) setEditingGame(null);
  }

  function handleOpenActions(game) {
    setActionGame(game);
  }

  function handleOpenEdit(game) {
    setActionGame(null);
    setEditingGame(game);
  }

  function handleConfirmForceClose(game) {
    setActionGame(null);
    setForceKillTarget({
      id: game.id,
      name: game.name,
      exeName: game.resolvedExe,
    });
  }

  return (
    <div className={`home-page home-page--${view}`}>
      {/* INÍCIO — 1. Painel do PC (estado, telemetria, volume e ações frequentes) */}
      {isHome && topPanel}

      {/* 2. Em execução: jogo aberto e tempo da sessão */}
      {isHome && activeGames.length > 0 && (
        <section className="home-section home-running" aria-labelledby="running-title">
          <h2 id="running-title" className="home-section__title">
            Em execução
          </h2>
          <NowPlaying activeGames={activeGames} onForceClose={handleConfirmForceClose} onDismiss={dismiss} />
          {Boolean(currentSession) && (
            <TelemetryCard
              session={currentSession}
              totalSeconds={totalSeconds}
              gamesCount={games.length}
              onOpen={onOpenStats}
            />
          )}
        </section>
      )}

      {/* 3. Atalhos */}
      {isHome && actionsPanel}

      {/* GAMES — 4. Continuar jogando */}
      {isGames && recentGames.length > 0 && (
        <ContinueRail
          games={recentGames}
          runningIds={runningIds}
          launchingId={launchingId}
          onLaunch={launch}
          onOpenActions={handleOpenActions}
        />
      )}

      {/* 5. Biblioteca completa */}
      {isGames && (
      <section className="home-section library-block" aria-labelledby="library-title">
        <div className="home-section__head">
          <h2 id="library-title" className="home-section__title">
            Biblioteca
          </h2>
          {games.length > 0 && <span className="home-section__count">{games.length} jogos</span>}
        </div>

        {/* Busca, filtros, gêneros, ordenação e grade/lista */}
        <LibraryToolbar
          search={search}
          onSearch={setSearch}
          filter={filter}
          onFilter={setFilter}
          counts={counts}
          genre={activeGenre}
          onGenre={setGenre}
          genres={genres}
          sortBy={sortBy}
          onSort={setSortBy}
          viewMode={viewMode}
          onViewMode={setViewMode}
        />

        {/* 5. Catálogo de Jogos (ou Skeleton / Vazio) */}
        {loading ? (
          <LibrarySkeleton count={viewMode === "list" ? 8 : 6} viewMode={viewMode} />
        ) : displayedGames.length === 0 ? (
          <EmptyLibrary
            hasFilter={Boolean(search.trim() || filter !== "all" || activeGenre !== "all")}
            onClearFilter={() => {
              setSearch("");
              setFilter("all");
              setGenre("all");
            }}
            onRescan={rescan}
            refreshing={refreshing}
          />
        ) : viewMode === "grid" ? (
          <div className="games-grid">
            {displayedGames.map((game) => (
              <GameCard
                key={game.id}
                game={game}
                running={runningIds.has(game.id)}
                launching={launchingId === game.id}
                onLaunch={launch}
                onOpenActions={handleOpenActions}
              />
            ))}
          </div>
        ) : (
          <div className="games-list">
            {displayedGames.map((game) => (
              <GameRow
                key={game.id}
                game={game}
                running={runningIds.has(game.id)}
                launching={launchingId === game.id}
                onLaunch={launch}
                onOpenActions={handleOpenActions}
              />
            ))}
          </div>
        )}
      </section>
      )}

      {/* Sheets e diálogos de ação */}
      <GameActionsSheet
        game={actionGame}
        running={actionGame ? runningIds.has(actionGame.id) : false}
        pcOnline={pcStatus.online}
        onClose={() => setActionGame(null)}
        onLaunch={launch}
        onFavorite={toggleFavorite}
        onEdit={handleOpenEdit}
        onAchievements={onOpenAchievements}
        onSaves={(g) => setSavesGame(g)}
        onSoftClose={(g) => onSoftClose(g)}
        onForceClose={handleConfirmForceClose}
      />

      <EditGameSheet
        game={editingGame}
        saving={savingEdit}
        onClose={() => setEditingGame(null)}
        onSave={handleSaveEdit}
        onAchievements={onOpenAchievements}
        onOpenSaves={(g) => setSavesGame(g)}
      />

      <SaveManagerSheet
        game={savesGame}
        running={savesGame ? runningIds.has(savesGame.id) : false}
        onClose={() => setSavesGame(null)}
        onUpdated={() => reloadLibrary()}
        onOpenSupabaseSettings={onOpenSupabaseSettings}
      />

      <ConfirmDialog
        open={Boolean(forceKillTarget)}
        title="🛑 Forçar encerramento?"
        message={`Deseja forçar o encerramento do processo de "${forceKillTarget?.name}"? Dados não salvos no jogo podem ser perdidos.`}
        confirmLabel="Forçar encerramento"
        cancelLabel="Cancelar"
        tone="danger"
        onConfirm={() => {
          const target = forceKillTarget;
          setForceKillTarget(null);
          close({ force: true, target });
        }}
        onCancel={() => setForceKillTarget(null)}
      />
    </div>
  );
}
