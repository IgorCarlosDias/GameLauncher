import { useCallback, useEffect, useState } from "react";

const PAGES = ["library", "games", "remote", "stats", "settings"];
const SETTINGS_TABS = new Set(["account", "steam", "automation"]);

function normalizeSettingsTab(rawTab) {
  return SETTINGS_TABS.has(rawTab) ? rawTab : "account";
}

function parseHash() {
  const hash = typeof window !== "undefined" ? window.location.hash.replace(/^#/, "") : "";
  // Ignora hashes de retorno OAuth (#access_token=..., #error=...) para não quebrar a rota
  if (
    hash.includes("access_token=") ||
    hash.includes("refresh_token=") ||
    hash.startsWith("error=")
  ) {
    return { page: "library", settingsTab: "account" };
  }

  const [rawPath, query = ""] = hash.split("?");
  const [name, slashTab] = rawPath.split("/");
  const page = PAGES.includes(name) ? name : "library";
  const queryTab = new URLSearchParams(query).get("tab");
  const settingsTab = normalizeSettingsTab(queryTab || slashTab);
  return { page, settingsTab };
}

/**
 * Roteamento por hash (#library, #games, #remote, #stats, #settings?tab=account).
 * Aceita tanto `navigate("settings", { tab: "steam" })` quanto `navigate("settings", "steam")`
 * ou `navigate("library", null)` sem quebrar.
 */
export function useRoute() {
  const [route, setRoute] = useState(parseHash);

  useEffect(() => {
    const sync = () => setRoute(parseHash());
    window.addEventListener("hashchange", sync);
    window.addEventListener("popstate", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("popstate", sync);
    };
  }, []);

  const navigate = useCallback((nextPage, tabOrOptions) => {
    const safePage = PAGES.includes(nextPage) ? nextPage : "library";
    const rawTab =
      typeof tabOrOptions === "string"
        ? tabOrOptions
        : tabOrOptions && typeof tabOrOptions === "object"
          ? tabOrOptions.tab
          : undefined;
    const safeTab = safePage === "settings" ? normalizeSettingsTab(rawTab) : "account";
    const hash =
      safePage === "library"
        ? ""
        : safePage === "settings"
          ? `#settings?tab=${safeTab}`
          : `#${safePage}`;

    // pushState cria entradas no histórico: o gesto/botão Voltar do navegador (PWA) volta de página.
    // Trocar só a aba das Configurações usa replaceState para não poluir o histórico.
    const nextUrl = `${window.location.pathname}${window.location.search}${hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl !== currentUrl) {
      const sameSettingsPage = safePage === "settings" && parseHash().page === "settings";
      if (sameSettingsPage) window.history.replaceState(null, "", nextUrl);
      else window.history.pushState(null, "", nextUrl);
    }
    setRoute({ page: safePage, settingsTab: safeTab });
  }, []);

  return { ...route, navigate };
}
