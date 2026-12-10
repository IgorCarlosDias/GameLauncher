// Funções puras de parsing, formatação e sanitização (testáveis isoladamente).

// =========================
// CAPAS
// =========================

function sanitizeCoverName(name) {
  return (
    String(name ?? "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "") || "game"
  );
}

const ALLOWED_COVER_HOSTS = [
  "cdn2.steamgriddb.com",
  "cdn.steamgriddb.com",
  "www.steamgriddb.com",
  "cdn.cloudflare.steamstatic.com",
  "shared.akamai.steamstatic.com",
  "shared.fastly.steamstatic.com",
  "steamcdn-a.akamaihd.net",
  "avatars.steamstatic.com",
  "images.igdb.com",
  "i.imgur.com",
  "media.rawg.io",
  "upload.wikimedia.org",
  "raw.githubusercontent.com",
];

function buildSafeCoverUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") {
    return null;
  }
  const hostname = parsed.hostname.toLowerCase();
  const safeHost = ALLOWED_COVER_HOSTS.find((h) => h === hostname);
  if (!safeHost) {
    return null;
  }
  if (!parsed.pathname || !parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) {
    return null;
  }
  return `https://${safeHost}${parsed.pathname}${parsed.search}`;
}

// =========================
// STEAM localconfig.vdf
// =========================

// Extrai Playtime (em minutos) e LastPlayed (timestamp Unix) da seção "apps" do localconfig.vdf
function parseSteamAppsPlaytime(vdfContent) {
  const result = new Map();
  const lines = String(vdfContent ?? "").split(/\r?\n/);
  const keyStack = [];
  let pendingKey = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("//")) continue;

    if (line === "{") {
      keyStack.push(pendingKey || "");
      pendingKey = null;
      continue;
    }

    if (line === "}") {
      keyStack.pop();
      pendingKey = null;
      continue;
    }

    const kvMatch = line.match(/^"([^"]+)"\s+"([^"]*)"$/);
    if (kvMatch) {
      const k = kvMatch[1].toLowerCase();
      const v = kvMatch[2];
      const parentKey = keyStack[keyStack.length - 1] || "";
      const grandParentKey = (keyStack[keyStack.length - 2] || "").toLowerCase();

      if (grandParentKey === "apps" && /^\d+$/.test(parentKey)) {
        if (!result.has(parentKey)) {
          result.set(parentKey, { playtimeMinutes: 0, lastPlayedUnix: 0 });
        }
        const entry = result.get(parentKey);
        if (k === "playtime") {
          entry.playtimeMinutes = Math.max(entry.playtimeMinutes, parseInt(v, 10) || 0);
        } else if (k === "lastplayed") {
          entry.lastPlayedUnix = Math.max(entry.lastPlayedUnix, parseInt(v, 10) || 0);
        }
      }
      pendingKey = null;
      continue;
    }

    const keyMatch = line.match(/^"([^"]+)"$/);
    if (keyMatch) {
      pendingKey = keyMatch[1];
    }
  }

  return result;
}

// =========================
// DURAÇÕES (playtime.json)
// =========================

function formatDurationText(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total === 0) return "0m";
  if (total < 60) return `${total}s`;
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  if (hrs > 0) {
    return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  }
  return `${mins}m`;
}

function parseHumanDuration(val) {
  if (typeof val === "number" && Number.isFinite(val)) {
    return Math.max(0, Math.round(val));
  }
  if (typeof val !== "string") return null;
  const trimmed = val.trim().slice(0, 64).toLowerCase();
  if (!trimmed) return null;

  const directNum = Number(trimmed);
  if (Number.isInteger(directNum) && !trimmed.includes(" ")) {
    return Math.max(0, directNum);
  }

  // Formato "HH:MMh" / "HH:MM"
  const clock = /^(\d{1,6})\s*:\s*([0-5]?\d)\s*h?$/.exec(trimmed);
  if (clock) return Number(clock[1]) * 3600 + Number(clock[2]) * 60;
  if (trimmed.includes(":")) return null;

  let total = 0;
  let matched = false;
  let numBuf = "";
  const len = trimmed.length;

  for (let i = 0; i < len; i++) {
    const ch = trimmed[i];
    if ((ch >= "0" && ch <= "9") || ch === "." || ch === ",") {
      numBuf += ch === "," ? "." : ch;
      continue;
    }
    if (ch === " ") {
      continue;
    }
    if (numBuf) {
      const parsed = parseFloat(numBuf);
      numBuf = "";
      if (Number.isFinite(parsed)) {
        if (ch === "h") {
          total += Math.round(parsed * 3600);
          matched = true;
        } else if (ch === "m" && trimmed[i + 1] !== "s") {
          total += Math.round(parsed * 60);
          matched = true;
        } else if (ch === "s") {
          total += Math.round(parsed);
          matched = true;
        }
      }
    }
  }

  return matched ? Math.max(0, total) : null;
}

function resolveImportedDuration(rawVal, formattedVal, existingSec) {
  let sec =
    typeof rawVal === "number" && Number.isFinite(rawVal)
      ? Math.max(0, Math.round(rawVal))
      : parseHumanDuration(rawVal);

  if (typeof formattedVal === "string") {
    const fromFmt = parseHumanDuration(formattedVal);
    if (fromFmt !== null) {
      if (sec === null) {
        sec = fromFmt;
      } else if (
        formatDurationText(sec).toLowerCase() !== formattedVal.trim().toLowerCase() &&
        fromFmt !== sec &&
        (existingSec === undefined || sec === existingSec)
      ) {
        // Caso o usuário tenha editado o campo *Formatted manualmente no JSON
        sec = fromFmt;
      }
    }
  }
  return sec;
}

function matchGameRecord(item, dbGames) {
  const itemPath = String(item.path || item.file || "").trim().toLowerCase();
  const itemSteam = item.steamId || item.steam_id ? String(item.steamId || item.steam_id).trim() : "";
  const itemOrig = String(item.originalName || item.name || "").trim().toLowerCase();
  const itemName = String(item.name || item.customName || item.custom_name || "").trim().toLowerCase();
  const itemExe = String(item.resolvedExe || item.resolved_exe || "").trim().toLowerCase();

  if (itemPath) {
    const byPath = dbGames.find((g) => String(g.path || "").toLowerCase() === itemPath);
    if (byPath) return byPath;
  }
  if (itemSteam) {
    const bySteam = dbGames.find((g) => g.steam_id && String(g.steam_id) === itemSteam);
    if (bySteam) return bySteam;
  }
  if (itemOrig) {
    const byOrig = dbGames.find(
      (g) =>
        String(g.name || "").toLowerCase() === itemOrig ||
        String(g.custom_name || "").toLowerCase() === itemOrig
    );
    if (byOrig) return byOrig;
  }
  if (itemName) {
    const byName = dbGames.find(
      (g) =>
        String(g.custom_name || "").toLowerCase() === itemName ||
        String(g.name || "").toLowerCase() === itemName
    );
    if (byName) return byName;
  }
  if (itemExe && itemExe.endsWith(".exe")) {
    const byExe = dbGames.filter((g) => String(g.resolved_exe || "").toLowerCase() === itemExe);
    if (byExe.length === 1) return byExe[0];
  }
  return null;
}

// =========================
// .env / SEGREDOS
// =========================

function sanitizeEnvValue(val) {
  return String(val ?? "")
    .replace(/[\r\n]/g, "")
    .trim();
}

function maskSecretHint(secret) {
  const s = String(secret || "").trim();
  if (!s) return "";
  if (s.length <= 4) return "••••••••";
  return `••••••••${s.slice(-4)}`;
}

module.exports = {
  sanitizeCoverName,
  ALLOWED_COVER_HOSTS,
  buildSafeCoverUrl,
  parseSteamAppsPlaytime,
  formatDurationText,
  parseHumanDuration,
  resolveImportedDuration,
  matchGameRecord,
  sanitizeEnvValue,
  maskSecretHint,
};
