import { http, wakeHttp } from "./client";

const data = (r) => r.data;

export const systemApi = {
  /** Ping leve e sem autenticação (GET /). Timeout curto para detectar PC offline rápido. */
  ping: () => http.get("/", { timeout: 3500 }).then(data),
  /** Envia o magic packet via relay (ou API principal). */
  wake: (payload) => wakeHttp.post("/system/wake", payload || {}).then(data),

  getStats: () => http.get("/system/stats").then(data),
  /** Informa ao PC o nome atual deste celular (lista de aparelhos vinculados). */
  reportDeviceName: (deviceName) => http.post("/device/name", { deviceName }).then(data),
  getAudio: () => http.get("/system/audio").then(data),
  getDisplay: () => http.get("/system/display").then(data),

  setVolume: (value) => http.post("/system/volume", { action: "set", value }).then(data),
  stepVolume: (action) => http.post("/system/volume", { action }).then(data),
  toggleMute: () => http.post("/system/volume", { action: "mute" }).then(data),
  setAudioDevice: (deviceId) => http.post("/system/audio/device", { deviceId }).then(data),
  setDisplay: (mode) => http.post("/system/display", { mode }).then(data),

  media: (action) => http.post("/system/media", { action }).then(data),
  key: (key) => http.post("/system/key", { key }).then(data),
  keyDown: (key, repeat = false) =>
    http.post("/system/key", { key, action: "down", repeat }).then(data),
  keyUp: (key) => http.post("/system/key", { key, action: "up" }).then(data),
  typeText: (text, submitEnter = false) =>
    http.post("/system/keyboard", { text, submitEnter }).then(data),

  mouseMove: (dx, dy) => http.post("/system/mouse", { action: "move", dx, dy }),
  mouseDown: (button = "left", repeat = false) =>
    http.post("/system/mouse", { action: "down", button, repeat }),
  mouseUp: (button = "left") => http.post("/system/mouse", { action: "up", button }),
  mouseClick: (button = "left") => http.post("/system/mouse", { action: "click", button }),
  mouseScroll: (delta) => http.post("/system/mouse", { action: "scroll", delta }),

  getPower: () => http.get("/system/power").then(data),
  power: (action, payload = {}) => http.post("/system/power", { action, ...payload }).then(data),

  getFileTransferConfig: () => http.get("/system/files/config").then(data),
  uploadFile: (file, { onProgress, signal } = {}) =>
    http
      .post("/system/files/upload", file, {
        params: { filename: file?.name || "arquivo.bin" },
        headers: {
          "Content-Type": "application/octet-stream",
        },
        timeout: 0,
        signal,
        onUploadProgress: (event) => {
          if (!onProgress) return;
          const total = event.total || file?.size || 0;
          const loaded = event.loaded || 0;
          const percent = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
          onProgress({ loaded, total, percent });
        },
      })
      .then(data),

  checkAppUpdate: ({ currentVersion = "", force = false } = {}) =>
    http
      .get("/system/app-update/check", {
        params: {
          ...(currentVersion ? { currentVersion } : {}),
          ...(force ? { force: "1" } : {}),
        },
        timeout: 15000,
      })
      .then(data),
};
