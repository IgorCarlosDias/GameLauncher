import { http } from "./client";

export const settingsApi = {
  get: () => http.get("/settings").then((r) => r.data),
  /** Patch isolado do bloco de automação (não depende dos demais campos do formulário). */
  updateAutomation: (automation) => http.put("/settings", { automation }).then((r) => r.data),
};
