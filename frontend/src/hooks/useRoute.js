import { useCallback, useEffect, useState } from "react";

const PAGES = ["library", "remote", "stats", "settings"];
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
 * Roteamento por hash (#library, #remote, #stats, #settings?tab=account).
 * Aceita tanto `navigate("settings", { tab: "steam" })` quanto `navigate("settings", "steam")`
 * ou `navigate("library", null)` sem quebrar.
 */
export function useRoute() {
  const [route, setRoute] = useState(parseHash);

  useEffect(() => {
    const sync = () => setRoute(parseHash());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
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

    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${window.location.search}${hash}`
    );
    setRoute({ page: safePage, settingsTab: safeTab });
  }, []);

  return { ...route, navigate };
}
