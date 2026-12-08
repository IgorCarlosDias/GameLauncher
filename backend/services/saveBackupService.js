const fs = require("fs");
const os = require("os");
const path = require("path");
const { dbRun, dbGet, dbAll } = require("../database");
const supabaseSync = require("./supabaseSync");
const {
  scanSaveDirectory,
  computeSaveSignature,
  createZipBuffer,
  extractZipBuffer,
} = require("../lib/zipArchive");

const BUCKET_NAME = "game-saves";
const CHUNK_SIZE_BYTES = 44 * 1024 * 1024; // 44 MB por parte (abaixo do limite de 50 MB do Supabase Free Tier)
const DEFAULT_MAX_BACKUPS = 5;
const SAFETY_BACKUP_DIR = path.join(__dirname, "..", "save_safety_backups");
const SQL_SETUP_FILE = path.join(__dirname, "..", "supabase_game_saves.sql");

// Trava em memória para evitar backups concorrentes do mesmo jogo
const runningOperations = new Set();

// Mapa de TitleIDs conhecidos de Nintendo Switch (incluindo variantes regionais US/EUR/JP)
const SWITCH_TITLE_IDS = [
  { pattern: /mario\s*kart\s*8/i, titleIds: ["0100152000022000"] },
  { pattern: /super\s*mario\s*bros\.?\s*wonder/i, titleIds: ["010015100B514000"] },
  { pattern: /crash\s*team\s*racing|nitro[\s-]*fueled/i, titleIds: ["0100F9F00C696000", "0100000011D90000"] },
  { pattern: /pokk[eé]n\s*tournament/i, titleIds: ["0100B3F000BE2000"] },
  { pattern: /super\s*smash\s*bros/i, titleIds: ["01006A800016E000"] },
  { pattern: /super\s*mario\s*odyssey/i, titleIds: ["0100000000010000"] },
  { pattern: /tears\s*of\s*the\s*kingdom/i, titleIds: ["0100F2C0115B6000"] },
  { pattern: /breath\s*of\s*the\s*wild/i, titleIds: ["01007EF00011E000"] },
  { pattern: /kirby.*forgotten\s*land/i, titleIds: ["01004D300C5AE000"] },
  { pattern: /mario\s*party\s*superstars/i, titleIds: ["01006FE013472000"] },
  { pattern: /mario\s*party\s*jamboree/i, titleIds: ["0100BF0014328000"] },
  { pattern: /luigi'?s\s*mansion\s*3/i, titleIds: ["0100DCA0064A6000"] },
  { pattern: /metroid\s*dread/i, titleIds: ["010093801237C000"] },
  { pattern: /animal\s*crossing/i, titleIds: ["01006F8002326000"] },
  { pattern: /pok[eé]mon\s*legends.*arceus/i, titleIds: ["01001F5010DFA000"] },
  { pattern: /pok[eé]mon\s*scarlet/i, titleIds: ["0100A3D008C5C000"] },
  { pattern: /pok[eé]mon\s*violet/i, titleIds: ["01008F6008C5E000"] },
];

const EMULATOR_EXE_NAMES = new Set([
  "yuzu",
  "suyu",
  "sudachi",
  "eden",
  "ryujinx",
  "citra",
  "citraqt",
  "pcsx2",
  "pcsx2qt",
  "psxfin",
  "duckstation",
  "epsxe",
  "rpcs3",
  "dolphin",
  "cemu",
  "retroarch",
  "ppsspp",
  "xenia",
  "fitgirllauncher",
]);

// Subpastas de produtoras comuns dentro de Documentos / Saved Games / AppData
const PUBLISHER_SUBFOLDERS = [
  "CAPCOM",
  "Capcom",
  "Bandai Namco Entertainment",
  "BANDAI NAMCO Entertainment",
  "CD Projekt Red",
  "Square Enix",
  "SEGA",
  "Konami",
  "Ubisoft",
  "WB Games",
  "Warner Bros. Interactive Entertainment",
  "VicariousVisions",
  "FromSoftware",
  "KoeiTecmo",
  "KOEI TECMO",
  "Activision",
  "id Software",
  "Insomniac Games",
  "PlayStation Studios",
  "Sony Interactive Entertainment",
  "EA Games",
  "Electronic Arts",
  "Rockstar Games",
  "2K Games",
  "THQ Nordic",
  "Arc System Works",
  "SNK",
];

// Pastas genéricas que nunca devem ser consideradas saves de um jogo específico
const FALSE_POSITIVE_FOLDER_NAMES = new Set([
  "jogos",
  "games",
  "my games",
  "steam",
  "epicgameslauncher",
  "unrealengine",
  "crashdumps",
  "crashreportclient",
  "temp",
  "tmp",
  "cache",
  "programs",
  "microsoft",
  "windows",
  "packages",
  "nvidia",
  "amd",
  "google",
  "mozilla",
  "discord",
]);

function normalizeToken(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(atalho|shortcut|launcher|remake|remastered|deluxe|edition)\b/gi, "")
    .replace(/[^a-z0-9]/g, "");
}

function slugifyIdentifier(identifier) {
  return (
    String(identifier || "game")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "") || "game"
  );
}

/**
 * Jogos da Steam oficial usam atalhos `.url` (steam://rungameid/...).
 * Jogos locais / não-Steam usam `.lnk` ou `.exe`.
 */
function isNonSteamGame(game) {
  if (!game) return false;
  return String(game.extension || "").toLowerCase() !== ".url";
}

function getWindowsEnvDirs() {
  const userProfile = process.env.USERPROFILE || os.homedir() || "C:\\Users\\Default";
  const appData = process.env.APPDATA || path.join(userProfile, "AppData", "Roaming");
  const localAppData = process.env.LOCALAPPDATA || path.join(userProfile, "AppData", "Local");
  const localLowAppData = path.join(userProfile, "AppData", "LocalLow");
  const publicDocs = process.env.PUBLIC
    ? path.join(process.env.PUBLIC, "Documents")
    : "C:\\Users\\Public\\Documents";

  const docCandidates = [
    path.join(userProfile, "OneDrive", "Documentos"),
    path.join(userProfile, "OneDrive", "Documents"),
    path.join(userProfile, "Documents"),
    path.join(userProfile, "Documentos"),
  ];
  const uniqueDocs = Array.from(new Set(docCandidates.filter((p) => fs.existsSync(p))));

  return {
    userProfile,
    appData,
    localAppData,
    localLowAppData,
    publicDocs,
    savedGames: path.join(userProfile, "Saved Games"),
    documentsDirs: uniqueDocs,
  };
}

/**
 * Garante que o usuário não aponte acidentalmente para uma pasta raiz do sistema operacional.
 */
function validateSavePath(candidatePath) {
  const raw = String(candidatePath || "").trim();
  if (!raw) {
    return { valid: false, message: "Caminho da pasta de save vazio." };
  }

  let resolved;
  try {
    resolved = path.resolve(raw);
  } catch {
    return { valid: false, message: "Caminho de diretório inválido." };
  }

  const parsed = path.parse(resolved);
  if (resolved === parsed.root) {
    return { valid: false, message: "Não é permitido selecionar a raiz do disco como pasta de save." };
  }

  const envDirs = getWindowsEnvDirs();
  const forbiddenExact = new Set(
    [
      envDirs.userProfile,
      envDirs.appData,
      envDirs.localAppData,
      envDirs.localLowAppData,
      envDirs.publicDocs,
      envDirs.savedGames,
      ...envDirs.documentsDirs,
      ...envDirs.documentsDirs.map((d) => path.join(d, "My Games")),
      process.env.WINDIR || "C:\\Windows",
      process.env.ProgramFiles || "C:\\Program Files",
      process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
      path.resolve(__dirname, "..", ".."),
    ]
      .filter(Boolean)
      .map((p) => path.resolve(p).toLowerCase())
  );

  if (forbiddenExact.has(resolved.toLowerCase())) {
    return {
      valid: false,
      message: "Selecione a subpasta específica do jogo (não uma pasta raiz do Windows).",
    };
  }

  const resolvedLower = resolved.toLowerCase();
  const isInsideDir = (parent, child) => {
    if (!parent) return false;
    const p = path.resolve(parent).toLowerCase();
    return child === p || child.startsWith(p + path.sep);
  };

  // Bloqueia subpastas críticas do Windows (Sistema, Program Files, Startup e diretório do próprio app)
  const forbiddenSubtrees = [
    process.env.WINDIR || "C:\\Windows",
    process.env.ProgramFiles || "C:\\Program Files",
    process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
    envDirs.appData ? path.join(envDirs.appData, "Microsoft", "Windows", "Start Menu") : null,
    process.env.PROGRAMDATA ? path.join(process.env.PROGRAMDATA, "Microsoft", "Windows", "Start Menu") : null,
    path.resolve(__dirname, "..", ".."),
  ].filter(Boolean);

  for (const blocked of forbiddenSubtrees) {
    if (isInsideDir(blocked, resolvedLower)) {
      return {
        valid: false,
        message: "Diretório bloqueado por segurança (pasta do Windows, Program Files ou Inicialização).",
      };
    }
  }

  // Restringe a pastas de saves conhecidas (Documents, AppData, Saved Games, Public Docs ou tmp em testes)
  const allowedRoots = [
    envDirs.appData,
    envDirs.localAppData,
    envDirs.localLowAppData,
    envDirs.savedGames,
    envDirs.publicDocs,
    ...envDirs.documentsDirs,
    os.tmpdir(),
  ].filter(Boolean);

  if (!allowedRoots.some((root) => isInsideDir(root, resolvedLower))) {
    return {
      valid: false,
      message: "A pasta de save deve estar dentro de Documentos, AppData ou Saved Games do usuário.",
    };
  }

  return { valid: true, resolved };
}

/**
 * Refina pastas de jogos Unreal Engine (ex.: AppData\Local\<Jogo>\Saved\SaveGames)
 * para apontar direto aos saves evitando logs/configs desnecessários.
 */
function refineEngineSaveFolder(folderPath) {
  const ueSaveGames = path.join(folderPath, "Saved", "SaveGames");
  if (fs.existsSync(ueSaveGames)) {
    const stats = scanSaveDirectory(ueSaveGames);
    if (stats.fileCount > 0) return ueSaveGames;
  }

  // Verifica se há arquivos na raiz (ex.: SplitFiction\SaveData.Split)
  try {
    const entries = fs.readdirSync(folderPath, { withFileTypes: true });
    const hasRootFiles = entries.some((e) => e.isFile() && !/^(desktop\.ini|thumbs\.db)$/i.test(e.name));
    if (hasRootFiles) return folderPath;
  } catch {
    return folderPath;
  }

  const ueSaved = path.join(folderPath, "Saved");
  if (fs.existsSync(ueSaved)) {
    const stats = scanSaveDirectory(ueSaved);
    if (stats.fileCount > 0) return ueSaved;
  }

  return folderPath;
}

/**
 * Avalia se uma pasta de Steam Emu (RUNE, CODEX, EMPRESS) possui saves reais (ex.: remote/)
 * ou apenas arquivos .ini de conquistas/estatísticas.
 */
function inspectSteamEmuFolder(emuPath) {
  const scan = scanSaveDirectory(emuPath);
  if (!scan.exists || scan.fileCount === 0) {
    return { exists: false, hasRealSaves: false, scan };
  }

  const realSaveFiles = scan.files.filter((f) => {
    const lower = f.relPath.toLowerCase();
    if (lower.startsWith("remote/") && !lower.endsWith(".ini")) return true;
    if (lower.startsWith("remote/")) return true;
    const base = path.basename(lower);
    return !["achievements.ini", "leaderboards.ini", "stats.ini", "user_stats.ini", "steam_autocloud.vdf"].includes(base);
  });

  return {
    exists: true,
    hasRealSaves: realSaveFiles.length > 0,
    scan,
  };
}

/**
 * Detecta pastas candidatas de save para um jogo (não-Steam, nativo ou emulador).
 */
async function detectGameSaveCandidates(game, options = {}) {
  if (!game) return { bestPath: null, candidates: [] };

  const envDirs = getWindowsEnvDirs();
  const candidatesMap = new Map();

  function addCandidate(dirPath, label, baseScore) {
    if (!dirPath) return;
    const check = validateSavePath(dirPath);
    if (!check.valid) return;

    const scan = scanSaveDirectory(check.resolved);
    if (!scan.exists || scan.fileCount === 0) return;

    const key = check.resolved.toLowerCase();
    const existing = candidatesMap.get(key);
    const score = baseScore + Math.min(5, Math.floor(scan.fileCount > 0 ? 2 : 0));

    if (!existing || score > existing.score) {
      candidatesMap.set(key, {
        path: check.resolved,
        label,
        score,
        fileCount: scan.fileCount,
        totalSize: scan.totalSize,
        latestMtime: scan.latestMtimeMs ? new Date(scan.latestMtimeMs).toISOString() : null,
      });
    }
  }

  // Se o jogo já possui um savePath manual válido, inclui como candidato principal
  if (game.savePath) {
    addCandidate(game.savePath, "Configurado neste jogo", 110);
  }

  // Resolve atalho (.lnk) para descobrir executável real e argumentos (ROMs de emuladores, etc.)
  let targetExe = game.resolvedExe || "";
  let targetArgs = "";
  let targetFullPath = game.file || "";

  if (String(game.extension || "").toLowerCase() === ".lnk" && typeof options.resolveShortcut === "function" && game.file) {
    try {
      const sc = await options.resolveShortcut(game.file);
      if (sc?.target) {
        targetFullPath = sc.target;
        targetExe = path.basename(sc.target);
        targetArgs = sc.args || "";
      }
    } catch {
      // Continua com metadados já salvos
    }
  }

  const steamId = game.steamId ? String(game.steamId).trim() : null;
  const rawTitles = [game.name, game.originalName, game.customName].filter(Boolean);
  const combinedTitle = rawTitles.join(" ");

  // Extrai stem limpo do executável (ex.: OnimushaWotS.exe -> onimushawots, Maneater-Win64-Shipping.exe -> maneater)
  const exeStemRaw = targetExe
    ? path
        .basename(targetExe, path.extname(targetExe))
        .replace(/(-Win64-Shipping|-WinGDK-Shipping|_Steam|_x64|-x64|Launcher)$/i, "")
    : "";

  const normExeStem = normalizeToken(exeStemRaw);
  const safeExeToken = EMULATOR_EXE_NAMES.has(normExeStem) ? "" : normExeStem;

  const searchTokens = Array.from(
    new Set(
      [...rawTitles.map(normalizeToken), safeExeToken].filter(
        (t) => t && t.length >= 4 && !EMULATOR_EXE_NAMES.has(t)
      )
    )
  );

  // =========================================================================
  // 1. EMULADORES STEAM (RUNE, CODEX, EMPRESS, Goldberg, OnlineFix, SKIDROW)
  // =========================================================================
  if (steamId) {
    const steamEmuRoots = [
      { label: "Steam RUNE", dir: path.join(envDirs.publicDocs, "Steam", "RUNE", steamId) },
      { label: "Steam CODEX", dir: path.join(envDirs.publicDocs, "Steam", "CODEX", steamId) },
      { label: "EMPRESS", dir: path.join(envDirs.publicDocs, "EMPRESS", steamId) },
      { label: "Goldberg SteamEmu", dir: path.join(envDirs.appData, "Goldberg SteamEmu Saves", steamId) },
      { label: "Steam RUNE (AppData)", dir: path.join(envDirs.appData, "Steam", "CODEX", steamId) },
      { label: "OnlineFix", dir: path.join(envDirs.publicDocs, "OnlineFix", steamId, "Saves") },
      { label: "SKIDROW", dir: path.join(envDirs.localAppData, "SKIDROW", steamId) },
    ];

    for (const emu of steamEmuRoots) {
      const info = inspectSteamEmuFolder(emu.dir);
      if (info.exists) {
        addCandidate(
          emu.dir,
          info.hasRealSaves ? `${emu.label} (AppID ${steamId})` : `${emu.label} — Stats/Conquistas (${steamId})`,
          info.hasRealSaves ? 98 : 45
        );
      }
    }
  }

  // =========================================================================
  // 2. EMULADORES DE CONSOLE (Switch Yuzu/Ryujinx, PS2 PCSX2, 3DS Citra, PS1)
  // =========================================================================
  const fullContext = `${combinedTitle} ${targetFullPath} ${targetArgs}`;

  // 2A. Nintendo Switch (Yuzu / Sudachi / Suyu / Eden / Ryujinx)
  if (/\b(yuzu|suyu|sudachi|eden|ryujinx)\b/i.test(fullContext) || /\.(nsp|xci|nsz)$/i.test(targetArgs)) {
    let switchTitleIds = [];
    const bracketMatch = fullContext.match(/\[(0100[0-9A-Fa-f]{12})\]/);
    if (bracketMatch) {
      switchTitleIds = [bracketMatch[1].toUpperCase()];
    } else {
      for (const item of SWITCH_TITLE_IDS) {
        if (item.pattern.test(combinedTitle) || item.pattern.test(targetArgs)) {
          switchTitleIds = item.titleIds;
          break;
        }
      }
    }

    const switchEmuNames = ["yuzu", "sudachi", "suyu", "eden"];
    for (const emuName of switchEmuNames) {
      const nandSaveRoot = path.join(envDirs.appData, emuName, "nand", "user", "save", "0000000000000000");
      if (!fs.existsSync(nandSaveRoot)) continue;

      if (switchTitleIds.length > 0) {
        try {
          for (const profileDir of fs.readdirSync(nandSaveRoot, { withFileTypes: true })) {
            if (!profileDir.isDirectory()) continue;
            const isActiveProfile = !/^0+$/.test(profileDir.name);
            for (const tid of switchTitleIds) {
              const titleSaveDir = path.join(nandSaveRoot, profileDir.name, tid);
              if (fs.existsSync(titleSaveDir)) {
                addCandidate(titleSaveDir, `${emuName} Save (${tid})`, isActiveProfile ? 100 : 98);
              }
            }
          }
        } catch {}
      } else if (/^(yuzu|nintendo\s*switch)$/i.test(game.originalName || game.name)) {
        addCandidate(nandSaveRoot, `Todos os Saves do ${emuName}`, 95);
      }
    }

    // Ryujinx
    const ryuSaveRoot = path.join(envDirs.appData, "Ryujinx", "bis", "user", "save");
    if (fs.existsSync(ryuSaveRoot) && /^(ryujinx|nintendo\s*switch)$/i.test(game.originalName || game.name)) {
      addCandidate(ryuSaveRoot, "Todos os Saves do Ryujinx", 94);
    }
  }

  // 2B. PlayStation 2 (PCSX2 / ISOs de PS2)
  if (
    /\b(pcsx2|playstation\s*2)\b/i.test(fullContext) ||
    (/\.(iso|chd|cso|bin)$/i.test(targetFullPath) && /playstation\s*2|ps2/i.test(targetFullPath))
  ) {
    const pcsx2Dirs = [
      ...envDirs.documentsDirs.map((d) => path.join(d, "PCSX2", "memcards")),
      path.join(envDirs.appData, "PCSX2", "memcards"),
      targetFullPath ? path.join(path.dirname(targetFullPath), "memcards") : null,
      "D:\\PCSX2\\memcards",
    ].filter(Boolean);

    for (const mcDir of pcsx2Dirs) {
      if (fs.existsSync(mcDir)) {
        addCandidate(mcDir, "Memory Cards do PCSX2", 96);
      }
    }
  }

  // 2C. Nintendo 3DS (Citra)
  if (/\bcitra\b/i.test(fullContext) || /\.(3ds|cci|cxi)$/i.test(targetFullPath)) {
    const citraSdmc = path.join(envDirs.appData, "Citra", "sdmc");
    if (fs.existsSync(citraSdmc)) {
      addCandidate(citraSdmc, "SDMC do Citra (3DS)", 92);
    }
  }

  // 2D. PlayStation 1 (DuckStation / pSX / ePSXe)
  if (/\b(duckstation|psxfin|epsxe|playstation\s*\(1994\)|ps1)\b/i.test(fullContext)) {
    const ps1Dirs = [
      ...envDirs.documentsDirs.map((d) => path.join(d, "DuckStation", "memcards")),
      path.join(envDirs.localAppData, "DuckStation", "memcards"),
      targetFullPath ? path.join(path.dirname(targetFullPath), "cards") : null,
      targetFullPath ? path.join(path.dirname(targetFullPath), "memcards") : null,
    ].filter(Boolean);

    for (const d of ps1Dirs) {
      if (fs.existsSync(d)) {
        addCandidate(d, "Memory Cards de PlayStation 1", 90);
      }
    }
  }

  // =========================================================================
  // 3. ALIASES / CODINOMES ESPECÍFICOS DE PC
  // =========================================================================
  if (/\bmortal\s*kombat\s*1\b/i.test(combinedTitle)) {
    addCandidate(path.join(envDirs.localAppData, "MK12", "Saved"), "Mortal Kombat 1 (MK12)", 97);
  }
  if (/\bmortal\s*kombat\s*11\b/i.test(combinedTitle)) {
    addCandidate(path.join(envDirs.localAppData, "MK11", "Saved"), "Mortal Kombat 11 (MK11)", 97);
  }
  if (/tony\s*hawk.*1\s*\+?\s*2|\bthps/i.test(combinedTitle)) {
    addCandidate(path.join(envDirs.localAppData, "VicariousVisions", "THPS"), "Tony Hawk's Pro Skater 1+2", 97);
  }
  if (/onimusha.*way\s*of\s*the\s*sword/i.test(combinedTitle)) {
    for (const docDir of envDirs.documentsDirs) {
      addCandidate(path.join(docDir, "CAPCOM", "OnimushaWotS"), "CAPCOM Onimusha", 97);
    }
  }
  if (/marvel\s*v(s\.?)?\s*capcom\s*3/i.test(combinedTitle)) {
    addCandidate(
      path.join(envDirs.localAppData, "Capcom", "ULTIMATE MARVEL VS. CAPCOM 3"),
      "Capcom UMvC3",
      97
    );
  }

  // =========================================================================
  // 4. PASTAS NATIVAS DO WINDOWS + SUBPASTAS DE PRODUTORAS
  // =========================================================================
  const standardRoots = [
    { label: "Saved Games", dir: envDirs.savedGames, priority: 95 },
    ...envDirs.documentsDirs.map((d) => ({
      label: "My Games",
      dir: path.join(d, "My Games"),
      priority: 94,
    })),
    ...envDirs.documentsDirs.map((d) => ({
      label: "Documentos",
      dir: d,
      priority: 91,
    })),
    { label: "AppData LocalLow", dir: envDirs.localLowAppData, priority: 90 },
    { label: "AppData Local", dir: envDirs.localAppData, priority: 88 },
    { label: "AppData Roaming", dir: envDirs.appData, priority: 87 },
  ];

  // Inclui subpastas de produtoras conhecidas (ex.: Documentos\CAPCOM, LocalLow\Bandai Namco Entertainment)
  const expandedRoots = [...standardRoots];
  for (const root of standardRoots) {
    if (!fs.existsSync(root.dir)) continue;
    for (const pub of PUBLISHER_SUBFOLDERS) {
      const pubDir = path.join(root.dir, pub);
      if (fs.existsSync(pubDir)) {
        expandedRoots.push({
          label: `${root.label} / ${pub}`,
          dir: pubDir,
          priority: root.priority + 2,
        });
      }
    }
  }

  for (const root of expandedRoots) {
    if (!fs.existsSync(root.dir)) continue;
    let entries;
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const lowerRaw = ent.name.toLowerCase();
      if (FALSE_POSITIVE_FOLDER_NAMES.has(lowerRaw) || lowerRaw.endsWith("-updater")) continue;

      const normEntry = normalizeToken(ent.name);
      if (!normEntry || normEntry.length < 4) continue;

      let matchType = null;
      for (const token of searchTokens) {
        if (normEntry === token) {
          matchType = "exact";
          break;
        }
        if (normEntry.length >= 6 && token.length >= 6) {
          if (token.includes(normEntry) || normEntry.includes(token)) {
            matchType = matchType || "partial";
          }
        }
      }

      if (!matchType) continue;

      const fullCandidate = refineEngineSaveFolder(path.join(root.dir, ent.name));
      const score = matchType === "exact" ? root.priority : root.priority - 8;
      addCandidate(fullCandidate, root.label, score);
    }
  }

  // =========================================================================
  // 5. SUBPASTAS DE SAVE NA PRÓPRIA PASTA DE INSTALAÇÃO DO JOGO (PORTABLE / RPCS3)
  // =========================================================================
  if (targetFullPath && fs.existsSync(targetFullPath)) {
    try {
      const installDir = fs.statSync(targetFullPath).isDirectory()
        ? targetFullPath
        : path.dirname(targetFullPath);

      const portableSubfolders = [
        "saves",
        "save",
        "SaveData",
        "Saved\\SaveGames",
        "userdata",
        "Profile",
        "dev_hdd0\\home\\00000001\\savedata",
      ];

      for (const rel of portableSubfolders) {
        const sub = path.join(installDir, rel);
        if (fs.existsSync(sub)) {
          addCandidate(sub, "Pasta de Instalação do Jogo", 86);
        }
      }
    } catch {}
  }

  const candidates = Array.from(candidatesMap.values()).sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.fileCount || 0) - (a.fileCount || 0);
  });

  return {
    bestPath: candidates[0]?.path || null,
    candidates,
  };
}

/**
 * Retorna o conteúdo do script SQL de configuração do Supabase Storage + Tabela.
 */
function getSetupSql() {
  try {
    return fs.readFileSync(SQL_SETUP_FILE, "utf8");
  } catch {
    return "-- Arquivo supabase_game_saves.sql não encontrado no servidor.";
  }
}

/**
 * Verifica se o bucket `game-saves` e a tabela `public.game_save_backups` estão prontos no Supabase.
 */
async function checkSaveStorageStatus() {
  const client = supabaseSync.getClient();
  if (!client) {
    return {
      configured: false,
      authenticated: false,
      ready: false,
      needSetupSql: false,
      error: "Supabase não configurado nas Configurações.",
    };
  }

  const authRes = await supabaseSync.ensureAuthenticated(client);
  if (!authRes.ok) {
    return {
      configured: true,
      authenticated: false,
      ready: false,
      needSetupSql: false,
      error: authRes.error,
    };
  }

  const { data: sessionData } = await client.auth.getSession();
  const userId = sessionData?.session?.user?.id || null;
  if (!userId) {
    return {
      configured: true,
      authenticated: false,
      ready: false,
      needSetupSql: false,
      error: "Cloud Saves exige login autenticado (configure E-mail e Senha na aba Supabase Cloud).",
    };
  }

  // 1. Verifica acesso à tabela `game_save_backups`
  const { error: tableErr } = await client
    .from("game_save_backups")
    .select("id")
    .limit(1);

  if (tableErr) {
    const needSql =
      tableErr.code === "PGRST205" ||
      tableErr.code === "42P01" ||
      tableErr.code === "42501" ||
      /could not find the table|relation .* does not exist|permission denied/i.test(tableErr.message || "");

    return {
      configured: true,
      authenticated: true,
      ready: false,
      needSetupSql: needSql,
      error: needSql
        ? "Tabela e Bucket de Cloud Saves ainda não foram criados no Supabase. Copie e execute o Script SQL no painel do Supabase."
        : tableErr.message,
    };
  }

  // 2. Verifica listagem na pasta do próprio usuário dentro do bucket `game-saves`
  const { error: storageErr } = await client.storage.from(BUCKET_NAME).list(userId, { limit: 1 });
  if (storageErr) {
    const needSql = /bucket not found|not found|row-level security|permission|accessdenied/i.test(
      storageErr.message || ""
    );
    return {
      configured: true,
      authenticated: true,
      ready: false,
      needSetupSql: needSql,
      error: needSql
        ? "Bucket 'game-saves' ou políticas RLS ausentes no Supabase. Execute o Script SQL de Cloud Saves."
        : storageErr.message,
    };
  }

  return {
    configured: true,
    authenticated: true,
    ready: true,
    needSetupSql: false,
    userId,
    bucket: BUCKET_NAME,
    error: null,
  };
}

function getStoragePartPaths(storagePath, partCount = 1) {
  const count = Math.max(1, Number(partCount) || 1);
  if (count === 1) return [storagePath];
  const paths = [];
  for (let i = 1; i <= count; i++) {
    paths.push(`${storagePath}.part${String(i).padStart(3, "0")}`);
  }
  return paths;
}

/**
 * Lista o histórico de backups de save de um jogo (priorizando nuvem e sincronizando cache SQLite).
 */
async function listGameSaveBackups(game) {
  const gameIdentifier = supabaseSync.getGameIdentifier(game);
  const client = supabaseSync.getClient();

  if (client) {
    const authRes = await supabaseSync.ensureAuthenticated(client);
    if (authRes.ok) {
      const { data, error } = await client
        .from("game_save_backups")
        .select("*")
        .eq("game_identifier", gameIdentifier)
        .order("created_at", { ascending: false })
        .limit(30);

      if (!error && Array.isArray(data)) {
        return data.map((row) => ({
          id: row.id,
          gameIdentifier: row.game_identifier,
          gameName: row.game_name,
          storagePath: row.storage_path,
          partCount: Number(row.part_count) || 1,
          fileSize: Number(row.file_size) || 0,
          uncompressedSize: Number(row.uncompressed_size) || 0,
          fileCount: Number(row.file_count) || 0,
          fileHash: row.file_hash,
          savePathHint: row.save_path_hint || null,
          source: row.source || "manual",
          deviceName: row.device_name || null,
          createdAt: row.created_at,
          fromCloud: true,
        }));
      }
    }
  }

  // Fallback offline via cache SQLite
  const localRows = await dbAll(
    `SELECT * FROM save_backups WHERE game_id = ? OR game_identifier = ? ORDER BY created_at DESC LIMIT 30`,
    [game.id, gameIdentifier]
  );

  return localRows.map((row) => ({
    id: row.cloud_id || row.id,
    localId: row.id,
    gameIdentifier: row.game_identifier,
    gameName: game.name,
    storagePath: row.storage_path,
    partCount: Number(row.part_count) || 1,
    fileSize: Number(row.file_size) || 0,
    uncompressedSize: Number(row.uncompressed_size) || 0,
    fileCount: Number(row.file_count) || 0,
    fileHash: row.file_hash,
    savePathHint: row.save_path || null,
    source: row.source || "manual",
    deviceName: row.device_name || null,
    createdAt: row.created_at,
    fromCloud: false,
  }));
}

/**
 * Remove versões antigas excedentes de um jogo na nuvem e no cache local (política de retenção).
 */
async function pruneOldBackups(client, game, gameIdentifier, maxKeep = DEFAULT_MAX_BACKUPS) {
  const limitKeep = Math.max(1, Math.min(25, Number(maxKeep) || DEFAULT_MAX_BACKUPS));
  const { data: rows, error } = await client
    .from("game_save_backups")
    .select("id, storage_path, part_count")
    .eq("game_identifier", gameIdentifier)
    .order("created_at", { ascending: false });

  if (error || !Array.isArray(rows) || rows.length <= limitKeep) return 0;

  const toDelete = rows.slice(limitKeep);
  const objectPaths = [];
  const idsToDelete = [];

  for (const item of toDelete) {
    idsToDelete.push(item.id);
    objectPaths.push(...getStoragePartPaths(item.storage_path, item.part_count));
  }

  if (objectPaths.length > 0) {
    await client.storage.from(BUCKET_NAME).remove(objectPaths).catch(() => {});
  }
  if (idsToDelete.length > 0) {
    await client.from("game_save_backups").delete().in("id", idsToDelete).catch(() => {});
  }
  for (const item of toDelete) {
    await dbRun("DELETE FROM save_backups WHERE storage_path = ?", [item.storage_path]).catch(() => {});
  }

  return toDelete.length;
}

/**
 * Realiza a compactação e upload do save do jogo para o Supabase Storage.
 */
async function backupGameSave(game, options = {}) {
  if (!game) throw new Error("Jogo inválido.");
  if (runningOperations.has(game.id)) {
    return { success: false, busy: true, message: "Já existe uma operação de save em andamento para este jogo." };
  }

  runningOperations.add(game.id);
  try {
    const status = await checkSaveStorageStatus();
    if (!status.ready) {
      return {
        success: false,
        needSetupSql: Boolean(status.needSetupSql),
        message: status.error || "Supabase Storage não está pronto para backup de saves.",
      };
    }

    // 1. Determina a pasta local de save (configurada ou auto-detectada)
    let targetSavePath = game.savePath ? String(game.savePath).trim() : "";
    if (!targetSavePath) {
      const detected = await detectGameSaveCandidates(game, { resolveShortcut: options.resolveShortcut });
      if (!detected.bestPath) {
        return {
          success: false,
          noSavePath: true,
          message: `Nenhuma pasta de save encontrada automaticamente para "${game.name}". Configure o caminho manualmente.`,
        };
      }
      targetSavePath = detected.bestPath;
      game.savePath = targetSavePath;
      await dbRun("UPDATE games SET save_path = ? WHERE id = ?", [targetSavePath, game.id]);
    }

    const pathValidation = validateSavePath(targetSavePath);
    if (!pathValidation.valid) {
      return { success: false, message: pathValidation.message };
    }
    targetSavePath = pathValidation.resolved;

    // 2. Verifica assinatura SHA-256 para evitar upload duplicado sem necessidade
    const force = Boolean(options.force);
    const sig = computeSaveSignature(targetSavePath);
    if (!sig.exists || sig.fileCount === 0 || !sig.hash) {
      return {
        success: false,
        emptySave: true,
        message: "A pasta de save existe, mas ainda não contém arquivos de progresso para enviar.",
      };
    }

    const client = supabaseSync.getClient();
    const gameIdentifier = supabaseSync.getGameIdentifier(game);

    if (!force && game.lastSaveHash && game.lastSaveHash === sig.hash) {
      return {
        success: true,
        skipped: true,
        reason: "unchanged",
        savePath: targetSavePath,
        hash: sig.hash,
        message: "O save já está idêntico ao último backup salvo na nuvem.",
      };
    }

    // Também checa se o último backup na nuvem já tem o mesmo hash (mesmo se SQLite local tiver sido resetado)
    if (!force) {
      const { data: latestCloud } = await client
        .from("game_save_backups")
        .select("id, file_hash, created_at")
        .eq("game_identifier", gameIdentifier)
        .order("created_at", { ascending: false })
        .limit(1);

      if (Array.isArray(latestCloud) && latestCloud[0]?.file_hash === sig.hash) {
        game.lastSaveHash = sig.hash;
        game.lastSaveBackupAt = latestCloud[0].created_at;
        await dbRun("UPDATE games SET last_save_hash = ?, last_save_backup_at = ? WHERE id = ?", [
          sig.hash,
          latestCloud[0].created_at,
          game.id,
        ]);
        return {
          success: true,
          skipped: true,
          reason: "unchanged",
          savePath: targetSavePath,
          hash: sig.hash,
          message: "O save na nuvem já está atualizado com o progresso atual.",
        };
      }
    }

    // 3. Compacta a pasta em formato ZIP
    const zipResult = createZipBuffer(targetSavePath);
    const now = new Date();
    const nowIso = now.toISOString();
    const tsCompact = nowIso.replace(/[-:.TZ]/g, "").slice(0, 14);
    const slug = slugifyIdentifier(gameIdentifier);
    const shortHash = zipResult.hash.slice(0, 8);
    const baseStoragePath = `${status.userId}/${slug}/save_${tsCompact}_${shortHash}.zip`;

    // 4. Faz upload em parte única (<= 44 MB) ou fatiado em múltiplas partes (> 44 MB)
    const partCount = Math.max(1, Math.ceil(zipResult.buffer.length / CHUNK_SIZE_BYTES));
    const partPaths = getStoragePartPaths(baseStoragePath, partCount);
    const uploadedPaths = [];

    try {
      for (let idx = 0; idx < partCount; idx++) {
        const start = idx * CHUNK_SIZE_BYTES;
        const end = Math.min(zipResult.buffer.length, start + CHUNK_SIZE_BYTES);
        const slice = partCount === 1 ? zipResult.buffer : zipResult.buffer.subarray(start, end);
        const destPath = partPaths[idx];

        const { error: upErr } = await client.storage.from(BUCKET_NAME).upload(destPath, slice, {
          contentType: partCount === 1 ? "application/zip" : "application/octet-stream",
          upsert: true,
        });

        if (upErr) {
          throw new Error(`Falha no upload para o Supabase Storage: ${upErr.message}`);
        }
        uploadedPaths.push(destPath);
      }

      // 5. Registra metadados na tabela `public.game_save_backups`
      const deviceName = os.hostname() || "PC";
      const source = options.source === "auto" ? "auto" : "manual";

      const { data: insertedRow, error: dbErr } = await client
        .from("game_save_backups")
        .insert({
          user_id: status.userId,
          game_identifier: gameIdentifier,
          game_name: game.name,
          storage_path: baseStoragePath,
          part_count: partCount,
          file_size: zipResult.compressedSize,
          uncompressed_size: zipResult.uncompressedSize,
          file_count: zipResult.fileCount,
          file_hash: zipResult.hash,
          save_path_hint: targetSavePath,
          source,
          device_name: deviceName,
          created_at: nowIso,
        })
        .select("*")
        .single();

      if (dbErr) {
        throw new Error(`Falha ao gravar histórico no Supabase: ${dbErr.message}`);
      }

      // 6. Atualiza SQLite local
      await dbRun(
        `INSERT OR REPLACE INTO save_backups
          (cloud_id, game_id, game_identifier, storage_path, part_count, file_size, uncompressed_size, file_count, file_hash, save_path, source, device_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          insertedRow?.id || null,
          game.id,
          gameIdentifier,
          baseStoragePath,
          partCount,
          zipResult.compressedSize,
          zipResult.uncompressedSize,
          zipResult.fileCount,
          zipResult.hash,
          targetSavePath,
          source,
          deviceName,
          nowIso,
        ]
      );

      game.lastSaveHash = zipResult.hash;
      game.lastSaveBackupAt = nowIso;
      await dbRun(
        "UPDATE games SET save_path = ?, last_save_hash = ?, last_save_backup_at = ? WHERE id = ?",
        [targetSavePath, zipResult.hash, nowIso, game.id]
      );

      // 7. Aplica política de retenção mantendo as N versões mais recentes
      const prunedCount = await pruneOldBackups(
        client,
        game,
        gameIdentifier,
        options.maxKeep || DEFAULT_MAX_BACKUPS
      );

      return {
        success: true,
        skipped: false,
        backup: {
          id: insertedRow?.id,
          storagePath: baseStoragePath,
          partCount,
          fileSize: zipResult.compressedSize,
          uncompressedSize: zipResult.uncompressedSize,
          fileCount: zipResult.fileCount,
          fileHash: zipResult.hash,
          savePathHint: targetSavePath,
          source,
          deviceName,
          createdAt: nowIso,
        },
        prunedCount,
        savePath: targetSavePath,
      };
    } catch (innerErr) {
      // Rollback dos objetos parciais em caso de falha no meio do upload
      if (uploadedPaths.length > 0) {
        await client.storage.from(BUCKET_NAME).remove(uploadedPaths).catch(() => {});
      }
      throw innerErr;
    }
  } finally {
    runningOperations.delete(game.id);
  }
}

/**
 * Baixa um backup da nuvem do Supabase, cria cópia preventiva local e restaura os arquivos do save.
 */
async function restoreGameSave(game, options = {}) {
  if (!game) throw new Error("Jogo inválido.");
  if (runningOperations.has(game.id)) {
    return { success: false, busy: true, message: "Já existe uma operação de save em andamento para este jogo." };
  }

  runningOperations.add(game.id);
  try {
    const status = await checkSaveStorageStatus();
    if (!status.ready) {
      return {
        success: false,
        needSetupSql: Boolean(status.needSetupSql),
        message: status.error || "Supabase Storage não disponível para restauração.",
      };
    }

    const client = supabaseSync.getClient();
    const gameIdentifier = supabaseSync.getGameIdentifier(game);

    let query = client.from("game_save_backups").select("*").eq("game_identifier", gameIdentifier);
    if (options.backupId) {
      query = query.eq("id", Number(options.backupId));
    } else {
      query = query.order("created_at", { ascending: false }).limit(1);
    }

    const { data: rows, error: fetchErr } = await query;
    if (fetchErr) {
      throw new Error(`Erro ao consultar backups na nuvem: ${fetchErr.message}`);
    }
    const targetBackup = Array.isArray(rows) ? rows[0] : null;
    if (!targetBackup) {
      return { success: false, message: "Nenhum backup encontrado na nuvem para este jogo." };
    }

    // Determina a pasta de destino local
    let destPath = game.savePath ? String(game.savePath).trim() : "";
    if (!destPath) {
      const detected = await detectGameSaveCandidates(game, { resolveShortcut: options.resolveShortcut });
      destPath = detected.bestPath || targetBackup.save_path_hint || "";
    }

    if (!destPath) {
      return {
        success: false,
        noSavePath: true,
        message: "Defina a pasta local onde o save deve ser restaurado antes de continuar.",
      };
    }

    const validation = validateSavePath(destPath);
    if (!validation.valid) {
      return { success: false, message: validation.message };
    }
    destPath = validation.resolved;

    // 1. Baixa o arquivo ZIP (ou reconstrói as partes)
    const partPaths = getStoragePartPaths(targetBackup.storage_path, targetBackup.part_count);
    const buffers = [];

    for (const partPath of partPaths) {
      const { data: blob, error: dlErr } = await client.storage.from(BUCKET_NAME).download(partPath);
      if (dlErr || !blob) {
        throw new Error(`Falha ao baixar arquivo do Supabase Storage: ${dlErr?.message || partPath}`);
      }
      const arrayBuf = await blob.arrayBuffer();
      buffers.push(Buffer.from(arrayBuf));
    }

    const fullZipBuffer = buffers.length === 1 ? buffers[0] : Buffer.concat(buffers);

    // 2. Cria cópia preventiva local do estado atual antes de sobrescrever (se existir e tiver arquivos)
    let safetyBackupFile = null;
    const existingScan = scanSaveDirectory(destPath);
    if (existingScan.exists && existingScan.fileCount > 0) {
      try {
        fs.mkdirSync(SAFETY_BACKUP_DIR, { recursive: true });
        const safetyZip = createZipBuffer(destPath);
        const slug = slugifyIdentifier(gameIdentifier);
        safetyBackupFile = path.join(SAFETY_BACKUP_DIR, `${slug}_pre_restore.zip`);
        fs.writeFileSync(safetyBackupFile, safetyZip.buffer);
      } catch (safetyErr) {
        console.warn("[Save Restore] Aviso ao criar backup preventivo local:", safetyErr.message);
      }
    }

    // 3. Extrai validando integridade CRC-32 e proteção Zip-Slip
    const extractRes = extractZipBuffer(fullZipBuffer, destPath);

    // 4. Sincroniza hash local para não disparar re-upload desnecessário
    const postSig = computeSaveSignature(destPath);
    const newHash = postSig.hash || targetBackup.file_hash;
    game.savePath = destPath;
    game.lastSaveHash = newHash;
    await dbRun("UPDATE games SET save_path = ?, last_save_hash = ? WHERE id = ?", [
      destPath,
      newHash,
      game.id,
    ]);

    return {
      success: true,
      restoredFiles: extractRes.restoredFiles,
      restoredBytes: extractRes.restoredBytes,
      savePath: destPath,
      safetyBackupFile,
      backupCreatedAt: targetBackup.created_at,
    };
  } finally {
    runningOperations.delete(game.id);
  }
}

/**
 * Exclui uma versão específica de backup da nuvem e do cache local.
 */
async function deleteGameSaveBackup(game, backupId) {
  const status = await checkSaveStorageStatus();
  if (!status.ready) {
    return { success: false, message: status.error || "Supabase não conectado." };
  }

  const client = supabaseSync.getClient();
  const gameIdentifier = supabaseSync.getGameIdentifier(game);

  const { data: rows, error } = await client
    .from("game_save_backups")
    .select("*")
    .eq("id", Number(backupId))
    .eq("game_identifier", gameIdentifier)
    .limit(1);

  if (error || !rows?.[0]) {
    return { success: false, message: "Backup não encontrado na nuvem." };
  }

  const target = rows[0];
  const partPaths = getStoragePartPaths(target.storage_path, target.part_count);

  await client.storage.from(BUCKET_NAME).remove(partPaths).catch(() => {});
  const { error: delErr } = await client.from("game_save_backups").delete().eq("id", target.id);
  if (delErr) {
    return { success: false, message: delErr.message };
  }

  await dbRun("DELETE FROM save_backups WHERE storage_path = ?", [target.storage_path]).catch(() => {});

  return { success: true, deletedId: target.id };
}

module.exports = {
  BUCKET_NAME,
  isNonSteamGame,
  validateSavePath,
  detectGameSaveCandidates,
  getSetupSql,
  checkSaveStorageStatus,
  listGameSaveBackups,
  backupGameSave,
  restoreGameSave,
  deleteGameSaveBackup,
};
