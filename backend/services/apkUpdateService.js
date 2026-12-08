const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const axios = require("axios");
const {
  normalizeVersion,
  versionToCode,
  isNewerVersion,
  buildApkFileName,
  parseApkFilename,
  parseSha256Content,
  resolveSafeDistFile,
  findLatestLocalApk,
  mergeReleaseCandidates,
  sanitizeReleaseNotes,
} = require("../lib/apkUpdate");

const ROOT_DIR = path.resolve(__dirname, "../..");
const DIST_RELEASE_DIR = path.join(ROOT_DIR, "dist-release");
const DEFAULT_GITHUB_REPO = "IgorCarlosDias/GameLauncher";
const GITHUB_REPO_REGEX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GITHUB_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutos

let githubReleaseCache = {
  fetchedAt: 0,
  data: null,
};

const sha256Cache = new Map();
const pendingRemoteDownloads = new Map();

function getConfiguredGithubRepo() {
  const candidate = String(process.env.GITHUB_REPO || DEFAULT_GITHUB_REPO).trim();
  return GITHUB_REPO_REGEX.test(candidate) ? candidate : DEFAULT_GITHUB_REPO;
}

function getGithubToken() {
  return String(process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "").trim();
}

/**
 * Calcula e faz cache do hash SHA-256 de um arquivo APK local.
 */
function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch (err) {
      return reject(err);
    }
    const cacheKey = `${filePath}:${stat.size}:${Math.floor(stat.mtimeMs)}`;
    if (sha256Cache.has(cacheKey)) {
      return resolve(sha256Cache.get(cacheKey));
    }

    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => {
      const digest = hash.digest("hex").toLowerCase();
      sha256Cache.set(cacheKey, digest);
      resolve(digest);
    });
  });
}

function extractApkAssetFromGithubRelease(rawRelease) {
  if (!rawRelease || typeof rawRelease !== "object") return null;
  const tagName = rawRelease.tag_name || rawRelease.tagName || "";
  const version = normalizeVersion(tagName);
  if (!version) return null;

  const assets = Array.isArray(rawRelease.assets) ? rawRelease.assets : [];
  const expectedName = buildApkFileName(version);
  const apkAsset =
    assets.find((a) => String(a?.name || "") === expectedName) ||
    assets.find((a) => Boolean(parseApkFilename(a?.name)));

  if (!apkAsset) return null;

  const shaAsset = assets.find((a) => String(a?.name || "") === `${apkAsset.name}.sha256`);

  const browserDownloadUrl = String(apkAsset.browser_download_url || apkAsset.url || "").trim();
  const shaBrowserDownloadUrl = String(shaAsset?.browser_download_url || shaAsset?.url || "").trim();

  return {
    version,
    versionCode: versionToCode(version),
    tagName: `v${version}`,
    fileName: apkAsset.name,
    sizeBytes: Number(apkAsset.size) || 0,
    publishedAt: rawRelease.published_at || rawRelease.publishedAt || null,
    releaseTitle: String(rawRelease.name || `GameLauncher v${version}`).trim(),
    releaseNotes: sanitizeReleaseNotes(rawRelease.body || ""),
    releaseUrl: String(rawRelease.html_url || rawRelease.url || "").trim(),
    githubDownloadUrl: browserDownloadUrl.startsWith("https://github.com/") ? browserDownloadUrl : "",
    githubShaDownloadUrl: shaBrowserDownloadUrl.startsWith("https://github.com/") ? shaBrowserDownloadUrl : "",
    githubAssetApiUrl: String(apkAsset.url || "").trim(),
    githubShaApiUrl: String(shaAsset?.url || "").trim(),
    sha256: null,
    source: "github",
  };
}

function fetchLatestGithubReleaseViaCli(repo) {
  return new Promise((resolve) => {
    execFile(
      "gh",
      [
        "release",
        "view",
        "--repo",
        repo,
        "--json",
        "tagName,name,body,publishedAt,url,assets",
      ],
      { encoding: "utf8", timeout: 9000, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) return resolve(null);
        try {
          const parsed = JSON.parse(stdout.trim());
          resolve(extractApkAssetFromGithubRelease(parsed));
        } catch {
          resolve(null);
        }
      }
    );
  });
}

async function fetchLatestGithubReleaseViaHttp(repo, token) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "GameLauncher-Updater",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const resp = await axios.get(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers,
    timeout: 8000,
    validateStatus: (s) => s >= 200 && s < 500,
  });
  if (resp.status !== 200 || !resp.data) return null;
  return extractApkAssetFromGithubRelease(resp.data);
}

/**
 * Consulta a última release publicada no GitHub (com cache de 10 minutos).
 * Funciona tanto em repositórios privados (via GITHUB_TOKEN ou `gh` CLI autenticado)
 * quanto em repositórios públicos (fallback HTTP anônimo).
 */
async function fetchLatestGithubRelease({ force = false } = {}) {
  const now = Date.now();
  if (!force && githubReleaseCache.fetchedAt > 0 && now - githubReleaseCache.fetchedAt < GITHUB_CACHE_TTL_MS) {
    return githubReleaseCache.data;
  }

  const repo = getConfiguredGithubRepo();
  const token = getGithubToken();
  let release = null;

  try {
    if (token) {
      release = await fetchLatestGithubReleaseViaHttp(repo, token);
    }
    if (!release) {
      release = await fetchLatestGithubReleaseViaCli(repo);
    }
    if (!release && !token) {
      release = await fetchLatestGithubReleaseViaHttp(repo, "");
    }
  } catch {
    release = null;
  }

  githubReleaseCache = {
    fetchedAt: now,
    data: release,
  };
  return release;
}

/**
 * Coleta as mensagens dos últimos commits locais caso não haja release notes do GitHub.
 */
function getFallbackLocalChangelog() {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["log", "-n", "5", "--pretty=format:- %s"],
      { cwd: ROOT_DIR, encoding: "utf8", timeout: 3000, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) return resolve("");
        resolve(sanitizeReleaseNotes(stdout.trim(), 1200));
      }
    );
  });
}

/**
 * Verifica se há uma nova versão do APK disponível para o aplicativo Android.
 */
async function checkForApkUpdate({ currentVersion = "", force = false } = {}) {
  const normalizedCurrent = normalizeVersion(currentVersion) || "";
  const localRelease = findLatestLocalApk(DIST_RELEASE_DIR);
  const githubRelease = await fetchLatestGithubRelease({ force });

  const best = mergeReleaseCandidates(localRelease, githubRelease);
  const checkedAt = new Date().toISOString();

  if (!best) {
    return {
      success: true,
      currentVersion: normalizedCurrent,
      latestVersion: normalizedCurrent || null,
      versionCode: versionToCode(normalizedCurrent),
      updateAvailable: false,
      source: "none",
      checkedAt,
      message: "Nenhum pacote APK encontrado em dist-release/ ou no GitHub Releases.",
    };
  }

  let sha256 = best.sha256 || null;
  if (!sha256 && best.filePath && fs.existsSync(best.filePath)) {
    try {
      sha256 = await computeFileSha256(best.filePath);
    } catch {
      sha256 = null;
    }
  }
  if (!sha256 && githubRelease?.githubShaDownloadUrl) {
    try {
      const shaResp = await axios.get(githubRelease.githubShaDownloadUrl, {
        timeout: 8000,
        responseType: "text",
      });
      sha256 = parseSha256Content(String(shaResp.data || ""));
    } catch {
      sha256 = null;
    }
  }

  let releaseNotes = best.releaseNotes || "";
  if (!releaseNotes) {
    releaseNotes = await getFallbackLocalChangelog();
  }

  const updateAvailable = isNewerVersion(best.version, normalizedCurrent);
  const githubRepo = getConfiguredGithubRepo();
  const canonicalGithubDownloadUrl =
    best.githubDownloadUrl ||
    githubRelease?.githubDownloadUrl ||
    `https://github.com/${githubRepo}/releases/download/v${best.version}/${best.fileName}`;

  return {
    success: true,
    currentVersion: normalizedCurrent,
    latestVersion: best.version,
    versionCode: best.versionCode,
    updateAvailable,
    source: best.source || "local",
    localCached: Boolean(best.filePath && fs.existsSync(best.filePath)),
    fileName: best.fileName,
    sizeBytes: best.sizeBytes || 0,
    sha256,
    publishedAt: best.publishedAt || null,
    releaseTitle: best.releaseTitle || `GameLauncher v${best.version}`,
    releaseNotes,
    releaseUrl: best.releaseUrl || "",
    githubDownloadUrl: canonicalGithubDownloadUrl,
    downloadPath: `/system/app-update/download?version=${encodeURIComponent(best.version)}`,
    checkedAt,
  };
}

/**
 * Baixa o APK (e .sha256) de uma GitHub Release para dist-release/ caso ainda não exista localmente.
 */
async function downloadReleaseFromGithubToDist(version) {
  const normalized = normalizeVersion(version);
  if (!normalized) {
    throw new Error("Versão solicitada inválida.");
  }

  if (pendingRemoteDownloads.has(normalized)) {
    return pendingRemoteDownloads.get(normalized);
  }

  const task = (async () => {
    fs.mkdirSync(DIST_RELEASE_DIR, { recursive: true });
    const fileName = buildApkFileName(normalized);
    const destApk = resolveSafeDistFile(DIST_RELEASE_DIR, fileName);
    const destSha = resolveSafeDistFile(DIST_RELEASE_DIR, `${fileName}.sha256`);
    if (!destApk || !destSha) {
      throw new Error("Caminho de destino inválido para o APK.");
    }

    if (fs.existsSync(destApk) && fs.statSync(destApk).size > 0) {
      return destApk;
    }

    const repo = getConfiguredGithubRepo();
    const token = getGithubToken();
    const tag = `v${normalized}`;
    const tmpDir = path.join(DIST_RELEASE_DIR, `.tmp-${normalized}-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });

    try {
      let downloadedViaHttp = false;

      if (token) {
        const ghRelease = await fetchLatestGithubRelease({ force: true });
        if (ghRelease && ghRelease.version === normalized && ghRelease.githubAssetApiUrl) {
          const resp = await axios.get(ghRelease.githubAssetApiUrl, {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "application/octet-stream",
              "User-Agent": "GameLauncher-Updater",
            },
            responseType: "stream",
            timeout: 120000,
            maxRedirects: 5,
          });
          const tmpApk = path.join(tmpDir, fileName);
          await new Promise((resolve, reject) => {
            const out = fs.createWriteStream(tmpApk);
            resp.data.pipe(out);
            out.on("finish", resolve);
            out.on("error", reject);
            resp.data.on("error", reject);
          });
          if (fs.existsSync(tmpApk) && fs.statSync(tmpApk).size > 0) {
            fs.renameSync(tmpApk, destApk);
            downloadedViaHttp = true;
          }
          if (ghRelease.githubShaApiUrl) {
            try {
              const shaResp = await axios.get(ghRelease.githubShaApiUrl, {
                headers: {
                  Authorization: `Bearer ${token}`,
                  Accept: "application/octet-stream",
                  "User-Agent": "GameLauncher-Updater",
                },
                responseType: "text",
                timeout: 15000,
              });
              const parsedSha = parseSha256Content(shaResp.data);
              if (parsedSha) {
                fs.writeFileSync(destSha, `${parsedSha}  ${fileName}`, "utf8");
              }
            } catch {
              // .sha256 opcional; backend calcula automaticamente do arquivo baixado
            }
          }
        }
      }

      if (!downloadedViaHttp) {
        await new Promise((resolve, reject) => {
          execFile(
            "gh",
            [
              "release",
              "download",
              tag,
              "--repo",
              repo,
              "-p",
              `${fileName}*`,
              "-D",
              tmpDir,
              "--clobber",
            ],
            { encoding: "utf8", timeout: 120000, windowsHide: true },
            (err, _stdout, stderr) => {
              if (err) {
                return reject(new Error(stderr?.trim() || err.message || "Falha ao baixar APK do GitHub."));
              }
              resolve();
            }
          );
        });

        const tmpApk = path.join(tmpDir, fileName);
        if (!fs.existsSync(tmpApk) || fs.statSync(tmpApk).size <= 0) {
          throw new Error(`Asset ${fileName} não encontrado na release ${tag}.`);
        }
        fs.renameSync(tmpApk, destApk);

        const tmpSha = path.join(tmpDir, `${fileName}.sha256`);
        if (fs.existsSync(tmpSha)) {
          try {
            fs.renameSync(tmpSha, destSha);
          } catch {}
        }
      }

      return destApk;
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
  })();

  pendingRemoteDownloads.set(normalized, task);
  try {
    return await task;
  } finally {
    pendingRemoteDownloads.delete(normalized);
  }
}

/**
 * Resolve e prepara o arquivo APK pronto para streaming ao dispositivo Android.
 */
async function resolveApkForDownload(requestedVersion = "") {
  let targetVersion = normalizeVersion(requestedVersion);

  if (!targetVersion) {
    const info = await checkForApkUpdate({ force: false });
    targetVersion = normalizeVersion(info.latestVersion);
  }

  if (!targetVersion) {
    return null;
  }

  const fileName = buildApkFileName(targetVersion);
  let apkPath = resolveSafeDistFile(DIST_RELEASE_DIR, fileName);
  if (!apkPath) return null;

  if (!fs.existsSync(apkPath)) {
    apkPath = await downloadReleaseFromGithubToDist(targetVersion);
  }

  if (!apkPath || !fs.existsSync(apkPath)) {
    return null;
  }

  const stat = fs.statSync(apkPath);
  if (stat.size <= 0) return null;

  let sha256 = null;
  const shaPath = resolveSafeDistFile(DIST_RELEASE_DIR, `${fileName}.sha256`);
  if (shaPath && fs.existsSync(shaPath)) {
    try {
      sha256 = parseSha256Content(fs.readFileSync(shaPath, "utf8"));
    } catch {}
  }
  if (!sha256) {
    sha256 = await computeFileSha256(apkPath);
  }

  return {
    version: targetVersion,
    fileName,
    filePath: apkPath,
    sizeBytes: stat.size,
    sha256,
  };
}

module.exports = {
  DIST_RELEASE_DIR,
  checkForApkUpdate,
  resolveApkForDownload,
};
