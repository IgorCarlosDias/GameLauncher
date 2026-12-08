import React, { useRef, useState, useEffect, useMemo } from "react";
import {
  BarChart3,
  ChevronRight,
  Clock,
  Cloud,
  Crown,
  Download,
  Gamepad2,
  History,
  RefreshCw,
  Search,
  Trophy,
  Tv,
  Upload,
  X,
} from "lucide-react";
import { coverUrl } from "../api";
import { formatPlayTimeDetailed, formatPlayTime, formatDateTime } from "../lib/format";
import Segmented from "../components/ui/Segmented";
import LiveDuration from "../components/ui/LiveDuration";
import { haptic } from "../lib/haptics";

function formatCouchSubtitle(couchSeconds) {
  const sec = Number(couchSeconds) || 0;
  if (sec <= 0) return "Sincronizado via JSON";
  if (sec >= 86400) {
    const days = (sec / 86400).toLocaleString("pt-BR", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
    return `Equivale a ${days} dias`;
  }
  if (sec >= 3600) {
    const hours = (sec / 3600).toLocaleString("pt-BR", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
    return `Equivale a ${hours} horas`;
  }
  const mins = Math.max(1, Math.round(sec / 60));
  return `${mins} min registrados`;
}

export default function StatsPage({ times, games, activeSession, onOpenGame }) {
  const fileInputRef = useRef(null);
  const [importMode, setImportMode] = useState("merge"); // 'merge' | 'replace'
  const [search, setSearch] = useState("");

  const { summary, sessions, busy, load, exportJson, importFile, reloadLocal, cloudPush } = times;

  useEffect(() => {
    load();
  }, [load]);

  const IMPORT_MODES = [
    { id: "merge", label: "Mesclar (Manter Maiores)" },
    { id: "replace", label: "Substituir pelo JSON" },
  ];

  // Ordena os jogos por tempo jogado acumulado
  const sortedGames = useMemo(() => {
    return [...games]
      .filter((g) => (g.playTime || 0) > 0)
      .sort((a, b) => (b.playTime || 0) - (a.playTime || 0));
  }, [games]);

  // Agregação reativa unificada (biblioteca Steam/PC + sessões registradas)
  const metrics = useMemo(() => {
    const gamesPlayTimeSeconds = sortedGames.reduce((acc, g) => acc + Math.max(0, Number(g.playTime) || 0), 0);
    const sessionsSeconds = (sessions || []).reduce(
      (acc, s) => acc + Math.max(0, Number(s.duration_seconds ?? s.durationSeconds) || 0),
      0
    );
    const couchTimeSeconds = Math.max(Number(summary?.couchTimeSeconds) || 0, sessionsSeconds);
    const totalSessionsRecorded = Math.max(Number(summary?.totalSessionsRecorded) || 0, (sessions || []).length);
    const totalPlayCount = Math.max(Number(summary?.totalPlayCount) || 0, totalSessionsRecorded);

    return {
      couchTimeSeconds,
      couchTimeFormatted: formatPlayTimeDetailed(couchTimeSeconds),
      gamesPlayTimeSeconds: Math.max(Number(summary?.gamesPlayTimeSeconds) || 0, gamesPlayTimeSeconds),
      gamesPlayTimeFormatted: formatPlayTimeDetailed(
        Math.max(Number(summary?.gamesPlayTimeSeconds) || 0, gamesPlayTimeSeconds)
      ),
      playedGamesCount: sortedGames.length,
      totalGames: games.length,
      totalSessionsRecorded,
      totalPlayCount,
    };
  }, [sortedGames, games.length, sessions, summary]);

  const maxPlayTime = sortedGames[0]?.playTime || 1;

  // Filtro de busca na lista de ranking
  const filteredSortedGames = useMemo(() => {
    if (!search.trim()) return sortedGames;
    const term = search.trim().toLowerCase();
    return sortedGames.filter((g) => g.name?.toLowerCase().includes(term));
  }, [sortedGames, search]);

  const getRankBadge = (actualRank) => {
    if (actualRank === 0) {
      return (
        <span className="stats-rank-badge stats-rank-badge--gold" title="1º Lugar">
          1
        </span>
      );
    }
    if (actualRank === 1) {
      return (
        <span className="stats-rank-badge stats-rank-badge--silver" title="2º Lugar">
          2
        </span>
      );
    }
    if (actualRank === 2) {
      return (
        <span className="stats-rank-badge stats-rank-badge--bronze" title="3º Lugar">
          3
        </span>
      );
    }
    return <span className="stats-rank-num">#{actualRank + 1}</span>;
  };

  const handleOpenGame = (game) => {
    haptic?.tap?.();
    if (onOpenGame) onOpenGame(game);
  };

  return (
    <div className="stats-page-container">
      <header className="page-header">
        <div className="page-header__title-row">
          <Clock size={20} className="page-header__icon page-header__icon--nav" aria-hidden="true" />
          <h2 className="page-title">Métricas & Telemetria</h2>
        </div>
        <p className="page-subtitle">Tempo de sofá, histórico de sessões e backup de dados</p>
      </header>

      {/* Sessão ativa ao vivo se houver jogo em execução */}
      {activeSession && (
        <div
          className="stats-live-banner"
          onClick={() => handleOpenGame(activeSession)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              handleOpenGame(activeSession);
            }
          }}
          role="button"
          tabIndex={0}
        >
          <div className="stats-live-thumb">
            {coverUrl(activeSession.cover) ? (
              <img src={coverUrl(activeSession.cover)} alt="" />
            ) : (
              <div className="stats-thumb-fallback">
                <Gamepad2 size={18} aria-hidden="true" />
              </div>
            )}
          </div>
          <div className="stats-live-info">
            <div className="stats-live-pill">
              <span className="live-dot" />
              <span>Sessão em andamento</span>
            </div>
            <strong className="stats-live-title">{activeSession.name}</strong>
            <span className="stats-live-timer">
              <Clock size={13} aria-hidden="true" />
              <LiveDuration startedAt={activeSession.startedAt} />
            </span>
          </div>
          <ChevronRight size={18} className="stats-live-chevron" aria-hidden="true" />
        </div>
      )}

      {/* Grid com os 4 cards principais de telemetria */}
      <div className="stats-metric-grid">
        <div className="metric-box metric-box--highlight">
          <div className="metric-box-icon-pill metric-box-icon-pill--nav">
            <Tv size={18} aria-hidden="true" />
          </div>
          <div className="metric-box-content">
            <span className="metric-box-label">Tempo Total no Sofá</span>
            <strong className="metric-box-number">
              {metrics.couchTimeFormatted}
            </strong>
            <span className="metric-box-sub">
              {formatCouchSubtitle(metrics.couchTimeSeconds)}
            </span>
          </div>
        </div>

        <div className="metric-box">
          <div className="metric-box-icon-pill metric-box-icon-pill--play">
            <Gamepad2 size={18} aria-hidden="true" />
          </div>
          <div className="metric-box-content">
            <span className="metric-box-label">Tempo em Jogos</span>
            <strong className="metric-box-number">
              {metrics.gamesPlayTimeFormatted}
            </strong>
            <span className="metric-box-sub">
              {metrics.playedGamesCount} de {metrics.totalGames} títulos
            </span>
          </div>
        </div>

        <div className="metric-box">
          <div className="metric-box-icon-pill metric-box-icon-pill--input">
            <BarChart3 size={18} aria-hidden="true" />
          </div>
          <div className="metric-box-content">
            <span className="metric-box-label">Sessões Concluídas</span>
            <strong className="metric-box-number">
              {metrics.totalSessionsRecorded}
            </strong>
            <span className="metric-box-sub">
              {metrics.totalPlayCount} partidas iniciadas
            </span>
          </div>
        </div>

        <div className="metric-box metric-box--wide-mobile">
          <div className="metric-box-icon-pill metric-box-icon-pill--audio">
            <Crown size={18} aria-hidden="true" />
          </div>
          <div className="metric-box-content">
            <span className="metric-box-label">Mais Jogado</span>
            <strong className="metric-box-number metric-box-number--full">
              {sortedGames[0]?.name || "—"}
            </strong>
            <span className="metric-box-sub">
              {sortedGames[0] ? formatPlayTime(sortedGames[0].playTime) : "Nenhum jogo ainda"}
            </span>
          </div>
        </div>
      </div>

      {/* Grid Responsivo (1 coluna mobile, 2 colunas desktop) */}
      <div className="stats-content-grid">
        {/* Coluna 1: Ranking de Jogos mais Jogados */}
        <section className="stats-section-card">
          <div className="stats-card-head">
            <div className="stats-card-head-title">
              <div className="stats-card-head-badge">
                <Trophy size={16} className="stats-badge-icon stats-badge-icon--audio" aria-hidden="true" />
                <h3>Ranking de Tempo por Jogo</h3>
              </div>
              <p>{sortedGames.length} títulos com tempo contabilizado</p>
            </div>
          </div>

          {sortedGames.length > 4 && (
            <div className="stats-search-wrapper">
              <Search size={15} className="stats-search-icon" aria-hidden="true" />
              <input
                type="text"
                className="stats-search-input"
                placeholder="Buscar título no ranking..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {search && (
                <button
                  type="button"
                  className="stats-search-clear"
                  onClick={() => setSearch("")}
                  aria-label="Limpar busca"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          )}

          {filteredSortedGames.length === 0 ? (
            <p className="muted-hint text-center py-4">
              {search ? "Nenhum jogo encontrado com esse termo." : "Nenhum tempo computado ainda. Inicie um jogo!"}
            </p>
          ) : (
            <div className="stats-games-ranking">
              {filteredSortedGames.map((game) => {
                const actualRank = sortedGames.findIndex((g) => g.id === game.id);
                const cover = coverUrl(game.cover);
                const percent = Math.min(100, Math.max(4, Math.round((game.playTime / maxPlayTime) * 100)));
                const isCurrent = activeSession?.id === game.id;

                return (
                  <div
                    key={game.id}
                    className={`stats-ranking-row ${isCurrent ? "is-live" : ""}`}
                    onClick={() => handleOpenGame(game)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        handleOpenGame(game);
                      }
                    }}
                    role="button"
                    tabIndex={0}
                  >
                    <div className="stats-rank-num-wrap">
                      {getRankBadge(actualRank)}
                    </div>
                    <div className="stats-rank-thumb">
                      {cover ? (
                        <img src={cover} alt="" loading="lazy" />
                      ) : (
                        <div className="stats-thumb-fallback">
                          <Gamepad2 size={16} aria-hidden="true" />
                        </div>
                      )}
                    </div>
                    <div className="stats-rank-info">
                      <div className="stats-rank-title-row">
                        <strong className="stats-rank-title">{game.name}</strong>
                        <span className="stats-rank-duration">
                          {isCurrent && <span className="live-dot-inline" title="Jogando agora" />}
                          {formatPlayTimeDetailed(game.playTime)}
                        </span>
                      </div>
                      <div className="stats-rank-bar-track">
                        <div
                          className="stats-rank-bar-fill"
                          style={{ width: `${percent}%` }}
                        />
                      </div>
                    </div>
                    <ChevronRight size={16} className="stats-rank-chevron" aria-hidden="true" />
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Coluna 2: Backup & Histórico */}
        <div className="stats-secondary-col">
          {/* Ações de Backup & JSON */}
          <section className="stats-section-card">
            <div className="stats-card-head">
              <div className="stats-card-head-title">
                <div className="stats-card-head-badge">
                  <Cloud size={16} className="stats-badge-icon stats-badge-icon--nav" aria-hidden="true" />
                  <h3>Backup & Sincronização (.JSON)</h3>
                </div>
                <p>Exporte seus dados para nuvem ou restaure em outro aparelho</p>
              </div>
            </div>

            <div className="import-mode-selector">
              <span className="field__label">Modo de Importação</span>
              <Segmented
                options={IMPORT_MODES}
                value={importMode}
                onChange={setImportMode}
                label="Modo de Importação"
                className="segmented--wide"
              />
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) importFile(file, importMode);
                e.target.value = "";
              }}
            />

            <div className="stats-action-buttons">
              <button
                type="button"
                className="btn btn-primary"
                onClick={exportJson}
                disabled={Boolean(busy)}
                title="Exportar JSON"
              >
                <Download size={15} />
                <span>{busy === "export" ? "Exportando..." : "Exportar JSON"}</span>
              </button>

              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => fileInputRef.current?.click()}
                disabled={Boolean(busy)}
                title="Importar Arquivo"
              >
                <Upload size={15} />
                <span>{busy === "import" ? "Importando..." : "Importar Arquivo"}</span>
              </button>

              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => reloadLocal(importMode)}
                disabled={Boolean(busy)}
                title="Lê novamente o arquivo backend/playtime.json"
              >
                <RefreshCw size={15} />
                <span>{busy === "reload" ? "Lendo..." : "Ler JSON Local"}</span>
              </button>

              <button
                type="button"
                className="btn btn-nav-soft"
                onClick={cloudPush}
                disabled={Boolean(busy)}
                title="Sincronizar com Supabase"
              >
                <Cloud size={15} />
                <span>{busy === "cloud" ? "Enviando..." : "Sync Supabase"}</span>
              </button>
            </div>
          </section>

          {/* Histórico Recente de Sessões */}
          {sessions.length > 0 && (
            <section className="stats-section-card">
              <div className="stats-card-head">
                <div className="stats-card-head-title">
                  <div className="stats-card-head-badge">
                    <History size={16} className="stats-badge-icon stats-badge-icon--input" aria-hidden="true" />
                    <h3>Histórico de Sessões Recentes</h3>
                  </div>
                  <p>Últimas {Math.min(sessions.length, 15)} partidas finalizadas</p>
                </div>
              </div>

              <div className="sessions-list">
                {sessions.slice(0, 15).map((s, idx) => (
                  <div key={s.id || idx} className="session-item-row">
                    <div className="session-item-icon">
                      <Gamepad2 size={16} aria-hidden="true" />
                    </div>
                    <div className="session-item-info">
                      <strong>{s.gameName || `Jogo #${s.gameId}`}</strong>
                      <small>
                        {s.endedAt
                          ? formatDateTime(s.endedAt)
                          : s.startedAt
                          ? formatDateTime(s.startedAt)
                          : "—"}
                      </small>
                    </div>
                    <div className="session-item-duration">
                      <Clock size={12} aria-hidden="true" />
                      <span>{s.durationFormatted || formatPlayTimeDetailed(s.duration)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
