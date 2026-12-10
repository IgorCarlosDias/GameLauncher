import { http } from "./client";

export const gamesApi = {
  list: () => http.get("/games").then((r) => r.data),
  rescan: () => http.post("/refresh").then((r) => r.data),
  toggleFavorite: (id) => http.post(`/games/${id}/favorite`).then((r) => r.data),
  searchCovers: (id, query) =>
    http.get(`/games/${id}/covers`, { params: { query } }).then((r) => r.data?.covers || []),
  update: (id, payload) => http.put(`/games/${id}`, payload).then((r) => r.data),
  /** Sincroniza o tempo dos jogos locais com a conta (o PC limita a frequência). */
  syncPlaytime: () => http.post("/games/playtime/sync").then((r) => r.data),

  play: (id) => http.post("/play", { id }).then((r) => r.data),
  getActive: () => http.get("/system/active-game").then((r) => r.data),
  close: (payload) => http.post("/system/close-game", payload).then((r) => r.data),
  clearActive: (id) => http.post("/system/clear-active", id ? { id } : {}).then((r) => r.data),

  getSaves: (id) => http.get(`/games/${id}/saves`).then((r) => r.data),
  detectSavePath: (id, apply = false) =>
    http.post(`/games/${id}/saves/detect`, { apply }).then((r) => r.data),
  backupSave: (id, { force = false } = {}) =>
    http.post(`/games/${id}/saves/backup`, { force }).then((r) => r.data),
  restoreSave: (id, { backupId = null } = {}) =>
    http.post(`/games/${id}/saves/restore`, { backupId }).then((r) => r.data),
  deleteSaveBackup: (id, backupId) =>
    http.delete(`/games/${id}/saves/${backupId}`).then((r) => r.data),
  getSavesSetup: () => http.get("/supabase/saves-setup").then((r) => r.data),
  backupAllSaves: () => http.post("/saves/backup-all").then((r) => r.data),
};
