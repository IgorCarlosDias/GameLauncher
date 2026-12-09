const fs = require("fs");
const path = require("path");

const APK_FILENAME_REGEX = /^GameLauncher-v(\d+\.\d+\.\d+)-android\.apk$/;
const SEMVER_REGEX = /^v?(\d+)\.(\d+)\.(\d+)$/;
const SHA256_REGEX = /\b([a-fA-F0-9]{64})\b/;

/**
 * Normaliza uma string de versão ("v1.15.0" ou "1.15.0") para "1.15.0", ou null se inválida.
 */
function normalizeVersion(raw) {
  const match = String(raw || "")
    .trim()
    .match(SEMVER_REGEX);
  if (!match) return null;
  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`;
}

/**
 * Converte versão SemVer ("1.15.0") para versionCode inteiro (mesma fórmula de scripts/bump-version.js).
 */
function versionToCode(raw) {
  const normalized = normalizeVersion(raw);
  if (!normalized) return 0;
  const [major, minor, patch] = normalized.split(".").map(Number);
  return major * 10000 + minor * 100 + patch;
}

/**
 * Compara duas versões SemVer (a vs b).
 * Retorna > 0 se a > b, < 0 se a < b, 0 se iguais.
 */
function compareSemver(a, b) {
  const na = normalizeVersion(a);
  const nb = normalizeVersion(b);
  if (!na && !nb) return 0;
  if (!na) return -1;
  if (!nb) return 1;

  const pa = na.split(".").map(Number);
  const pb = nb.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/**
 * Verifica se há atualização disponível (latest > current).
 */
function isNewerVersion(latest, current) {
  const nLatest = normalizeVersion(latest);
  const nCurrent = normalizeVersion(current);
  if (!nLatest) return false;
  if (!nCurrent) return true;
  return compareSemver(nLatest, nCurrent) > 0;
}

/**
 * Constrói o nome canônico de arquivo do APK de release para uma versão validada.
 */
function buildApkFileName(version) {
  const normalized = normalizeVersion(version);
  if (!normalized) return null;
  return `GameLauncher-v${normalized}-android.apk`;
}

/**
 * Extrai a versão de um nome de arquivo APK de release.
 */
function parseApkFilename(fileName) {
  const base = path.basename(String(fileName || "").trim());
  const match = base.match(APK_FILENAME_REGEX);
  if (!match) return null;
  return normalizeVersion(match[1]);
}

/**
 * Extrai o hash SHA-256 (64 hex chars lowercase) de um arquivo .sha256.
 */
function parseSha256Content(content) {
  const match = String(content || "").match(SHA256_REGEX);
  return match ? match[1].toLowerCase() : null;
}

/**
 * Resolve com segurança o caminho de um arquivo dentro do diretório dist-release.
 * Previne path traversal garantindo que o caminho final permaneça estritamente dentro de distDir.
 */
function resolveSafeDistFile(distDir, fileName) {
  const baseDir = path.resolve(distDir);
  const rawName = String(fileName || "");
  // Rejeita separadores de AMBAS as plataformas: no Linux (CI) "\\" não é separador
  // para o path.basename, mas continua perigoso se o arquivo for servido no Windows.
  if (!rawName || /[\\/\0]/.test(rawName) || rawName === "." || rawName === "..") return null;
  const safeName = path.basename(rawName);
  if (safeName !== rawName) return null;
  const fullPath = path.resolve(baseDir, safeName);
  if (!fullPath.startsWith(baseDir + path.sep)) return null;
  return fullPath;
}

/**
 * Escaneia o diretório dist-release local e retorna a release APK com maior versão SemVer.
 */
function findLatestLocalApk(distDir) {
  if (!distDir || !fs.existsSync(distDir)) return null;

  let entries = [];
  try {
    entries = fs.readdirSync(distDir, { withFileTypes: true });
  } catch {
    return null;
  }

  let best = null;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const version = parseApkFilename(entry.name);
    if (!version) continue;

    const fullPath = resolveSafeDistFile(distDir, entry.name);
    if (!fullPath) continue;

    let stat = null;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      continue;
    }
    if (!stat || stat.size <= 0) continue;

    if (!best || compareSemver(version, best.version) > 0) {
      let sha256 = null;
      const shaPath = resolveSafeDistFile(distDir, `${entry.name}.sha256`);
      if (shaPath && fs.existsSync(shaPath)) {
        try {
          sha256 = parseSha256Content(fs.readFileSync(shaPath, "utf8"));
        } catch {
          sha256 = null;
        }
      }

      best = {
        version,
        versionCode: versionToCode(version),
        fileName: entry.name,
        filePath: fullPath,
        sizeBytes: stat.size,
        mtimeMs: Math.floor(stat.mtimeMs),
        publishedAt: stat.mtime.toISOString(),
        sha256,
        source: "local",
      };
    }
  }

  return best;
}

/**
 * Combina os metadados da release local (dist-release/) com a release remota do GitHub,
 * sempre priorizando a maior versão SemVer e enriquecendo com release notes/URL do GitHub.
 */
function mergeReleaseCandidates(localRelease, githubRelease) {
  if (!localRelease && !githubRelease) return null;
  if (!githubRelease) return { ...localRelease };
  if (!localRelease) return { ...githubRelease };

  const cmp = compareSemver(githubRelease.version, localRelease.version);
  if (cmp > 0) {
    return {
      ...githubRelease,
      localCached: false,
      source: "github",
    };
  }

  if (cmp === 0) {
    return {
      ...localRelease,
      releaseTitle: githubRelease.releaseTitle || `GameLauncher v${localRelease.version}`,
      releaseNotes: githubRelease.releaseNotes || "",
      releaseUrl: githubRelease.releaseUrl || "",
      publishedAt: githubRelease.publishedAt || localRelease.publishedAt,
      sha256: localRelease.sha256 || githubRelease.sha256 || null,
      localCached: true,
      source: "local+github",
    };
  }

  return {
    ...localRelease,
    localCached: true,
    source: "local",
  };
}

/**
 * Limpa e limita release notes para exibição confortável no modal mobile.
 */
function sanitizeReleaseNotes(rawNotes, maxLength = 3500) {
  const text = String(rawNotes || "")
    .replace(/\r\n/g, "\n")
    .trim();
  if (!text) return "";
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength).trimEnd()}\n…`;
}

module.exports = {
  APK_FILENAME_REGEX,
  normalizeVersion,
  versionToCode,
  compareSemver,
  isNewerVersion,
  buildApkFileName,
  parseApkFilename,
  parseSha256Content,
  resolveSafeDistFile,
  findLatestLocalApk,
  mergeReleaseCandidates,
  sanitizeReleaseNotes,
};
