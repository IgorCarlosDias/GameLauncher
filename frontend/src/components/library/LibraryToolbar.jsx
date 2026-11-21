import { useState } from "react";
import { ArrowUpDown, Check, Filter, LayoutGrid, List, Search, X } from "lucide-react";
import { FILTERS, SORTS } from "../../lib/games";
import { haptic } from "../../lib/haptics";
import Sheet from "../ui/Sheet";

/**
 * Toolbar compacta da Biblioteca:
 * Linha 1: Busca + Ordenação + Alternador Grade/Lista.
 * Linha 2: Linha horizontal única (Todos, Favoritos, Steam, Local) + Botão Funil (Modal/Sheet de Gêneros).
 */
export default function LibraryToolbar({
  search,
  onSearch,
  filter,
  onFilter,
  counts,
  genre = "all",
  onGenre,
  genres = [],
  sortBy,
  onSort,
  viewMode,
  onViewMode,
}) {
  const [genreModalOpen, setGenreModalOpen] = useState(false);
  const hasActiveGenre = genre !== "all";
  const hasGenres = genres.length > 0 && Boolean(onGenre);

  return (
    <div className="toolbar">
      <div className="toolbar__row toolbar__row--search">
        <label className="search">
          <Search size={17} className="search__icon" aria-hidden="true" />
          <input
            type="search"
            className="search__input"
            placeholder="Buscar na biblioteca"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            enterKeyHint="search"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
          />
          {search && (
            <button
              type="button"
              className="search__clear"
              onClick={() => {
                haptic.tap();
                onSearch("");
              }}
              aria-label="Limpar busca"
            >
              <X size={15} />
            </button>
          )}
        </label>

        <label className="sort" title="Ordenar biblioteca">
          <ArrowUpDown size={15} className="sort__icon" aria-hidden="true" />
          <select
            value={sortBy}
            onChange={(e) => {
              haptic.tap();
              onSort(e.target.value);
            }}
            aria-label="Ordenar biblioteca"
          >
            {SORTS.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>

        <div className="view-toggle" role="group" aria-label="Modo de visualização">
          <button
            type="button"
            className={`view-toggle__btn${viewMode === "grid" ? " is-active" : ""}`}
            onClick={() => {
              haptic.tap();
              onViewMode("grid");
            }}
            aria-label="Grade"
            aria-pressed={viewMode === "grid"}
          >
            <LayoutGrid size={17} />
          </button>
          <button
            type="button"
            className={`view-toggle__btn${viewMode === "list" ? " is-active" : ""}`}
            onClick={() => {
              haptic.tap();
              onViewMode("list");
            }}
            aria-label="Lista"
            aria-pressed={viewMode === "list"}
          >
            <List size={17} />
          </button>
        </div>
      </div>

      {/* Linha única horizontal: Todos, Favoritos, Steam, Local + Botão Funil para Gêneros */}
      <div className="toolbar__row toolbar__row--filters">
        <div className="chips" role="group" aria-label="Filtrar por plataforma">
          {FILTERS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={`chip${filter === id ? " is-active" : ""}`}
              onClick={() => {
                haptic.tap();
                onFilter(id);
              }}
              aria-pressed={filter === id}
            >
              <span>{label}</span>
              <span className="chip__count">{counts[id]}</span>
            </button>
          ))}
        </div>

        {hasGenres && (
          <button
            type="button"
            className={`genre-funnel-btn${hasActiveGenre ? " is-active" : ""}`}
            onClick={() => {
              haptic.tap();
              setGenreModalOpen(true);
            }}
            aria-label={hasActiveGenre ? `Gênero filtrado: ${genre}` : "Filtrar por gênero"}
            aria-expanded={genreModalOpen}
            title={hasActiveGenre ? `Gênero: ${genre}` : "Filtrar por gênero"}
          >
            <Filter size={15} aria-hidden="true" />
            {hasActiveGenre && <span className="genre-funnel-btn__label">{genre}</span>}
            {hasActiveGenre && <span className="genre-funnel-btn__dot" aria-hidden="true" />}
          </button>
        )}
      </div>

      {/* Modal / Bottom-Sheet para seleção de Gênero */}
      <Sheet
        open={genreModalOpen}
        onClose={() => setGenreModalOpen(false)}
        title="Filtrar por Gênero"
        subtitle={hasActiveGenre ? `Ativo: ${genre}` : `${genres.length} gêneros disponíveis`}
        footer={
          hasActiveGenre ? (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                haptic.tap();
                onGenre("all");
                setGenreModalOpen(false);
              }}
            >
              Limpar gênero
            </button>
          ) : null
        }
      >
        <div className="genre-picker-grid" role="listbox" aria-label="Gêneros">
          <button
            type="button"
            role="option"
            aria-selected={genre === "all"}
            className={`genre-picker-item${genre === "all" ? " is-active" : ""}`}
            onClick={() => {
              haptic.tap();
              onGenre("all");
              setGenreModalOpen(false);
            }}
          >
            <span className="genre-picker-item__name">Todos os gêneros</span>
            <span className="genre-picker-item__right">
              <span className="genre-picker-item__count">{counts.all}</span>
              {genre === "all" && <Check size={15} aria-hidden="true" />}
            </span>
          </button>

          {genres.map(({ id, label, count }) => {
            const selected = genre === id;
            return (
              <button
                key={id}
                type="button"
                role="option"
                aria-selected={selected}
                className={`genre-picker-item${selected ? " is-active" : ""}`}
                onClick={() => {
                  haptic.tap();
                  onGenre(selected ? "all" : id);
                  setGenreModalOpen(false);
                }}
              >
                <span className="genre-picker-item__name">{label}</span>
                <span className="genre-picker-item__right">
                  <span className="genre-picker-item__count">{count}</span>
                  {selected && <Check size={15} aria-hidden="true" />}
                </span>
              </button>
            );
          })}
        </div>
      </Sheet>
    </div>
  );
}
