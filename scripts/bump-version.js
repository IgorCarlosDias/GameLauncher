#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT_DIR = path.resolve(__dirname, "..");
const GIT_DIR = path.join(ROOT_DIR, ".git");
const LOCK_FILE = path.join(GIT_DIR, "gl-version-bump.lock");

const FILES_TO_UPDATE = [
  "package.json",
  "backend/package.json",
  "frontend/package.json",
  "frontend/src/components/layout/AppHeader.jsx",
  "frontend/android/app/build.gradle",
];

function git(...args) {
  return execFileSync("git", args, {
    cwd: ROOT_DIR,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function isRebaseOrCherryPickInProgress() {
  const markers = ["rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD"];
  return markers.some((m) => fs.existsSync(path.join(GIT_DIR, m)));
}

function wasVersionAlreadyChangedInHead() {
  try {
    const diff = git("diff", "HEAD~1", "HEAD", "--", "package.json");
    return /^\+\s*"version"\s*:/m.test(diff);
  } catch {
    return false;
  }
}

function detectBumpTypeFromMessage(message) {
  const clean = String(message || "").trim();
  const [header = ""] = clean.split(/\r?\n/);

  if (/^[a-z]+(\([^)]*\))?!:/i.test(header) || /BREAKING CHANGE:/i.test(clean)) {
    return "major";
  }
  if (/^feat(\([^)]*\))?:/i.test(header)) {
    return "minor";
  }
  return "patch";
}

function computeNextVersion(currentVersion, bumpType) {
  const match = String(currentVersion || "")
    .trim()
    .match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) {
    throw new Error(`Versão atual inválida em package.json: "${currentVersion}"`);
  }
  let major = Number(match[1]);
  let minor = Number(match[2]);
  let patch = Number(match[3]);

  if (bumpType === "major") {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (bumpType === "minor") {
    minor += 1;
    patch = 0;
  } else {
    patch += 1;
  }

  return `${major}.${minor}.${patch}`;
}

function updateJsonVersion(relPath, nextVersion) {
  const fullPath = path.join(ROOT_DIR, relPath);
  if (!fs.existsSync(fullPath)) return;
  const raw = fs.readFileSync(fullPath, "utf8");
  const updated = raw.replace(
    /("version"\s*:\s*")([^"]+)(")/,
    `$1${nextVersion}$3`
  );
  if (updated !== raw) {
    fs.writeFileSync(fullPath, updated, "utf8");
  }
}

function updateAppHeaderVersion(relPath, nextVersion) {
  const fullPath = path.join(ROOT_DIR, relPath);
  if (!fs.existsSync(fullPath)) return;
  const raw = fs.readFileSync(fullPath, "utf8");
  const updated = raw.replace(
    /(<span\s+className="app-header__version">\s*v)([0-9]+\.[0-9]+\.[0-9]+)(\s*<\/span>)/,
    `$1${nextVersion}$3`
  );
  if (updated !== raw) {
    fs.writeFileSync(fullPath, updated, "utf8");
  }
}

function updateAndroidGradleVersion(relPath, nextVersion) {
  const fullPath = path.join(ROOT_DIR, relPath);
  if (!fs.existsSync(fullPath)) return;
  const match = String(nextVersion).match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return;
  const versionCode =
    Number(match[1]) * 10000 + Number(match[2]) * 100 + Number(match[3]);
  const raw = fs.readFileSync(fullPath, "utf8");
  const updated = raw
    .replace(/(\bversionCode\s+)\d+/, `$1${versionCode}`)
    .replace(/(\bversionName\s+")[^"]+(")/, `$1${nextVersion}$2`);
  if (updated !== raw) {
    fs.writeFileSync(fullPath, updated, "utf8");
  }
}

function applyVersionToFiles(nextVersion) {
  updateJsonVersion("package.json", nextVersion);
  updateJsonVersion("backend/package.json", nextVersion);
  updateJsonVersion("frontend/package.json", nextVersion);
  updateAppHeaderVersion("frontend/src/components/layout/AppHeader.jsx", nextVersion);
  updateAndroidGradleVersion("frontend/android/app/build.gradle", nextVersion);
}

function main() {
  const args = process.argv.slice(2);
  const isPostCommit = args.includes("--post-commit");

  if (process.env.GL_SKIP_VERSION_BUMP === "1") {
    return;
  }

  if (isPostCommit) {
    if (fs.existsSync(LOCK_FILE)) {
      try {
        fs.unlinkSync(LOCK_FILE);
      } catch {}
      return;
    }

    if (isRebaseOrCherryPickInProgress()) {
      return;
    }

    if (wasVersionAlreadyChangedInHead()) {
      return;
    }
  }

  const rootPkgPath = path.join(ROOT_DIR, "package.json");
  const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, "utf8"));
  const currentVersion = rootPkg.version;

  let bumpType = "patch";
  const explicitType = args.find((a) => ["patch", "minor", "major"].includes(a));

  if (explicitType) {
    bumpType = explicitType;
  } else if (isPostCommit) {
    const commitMsg = git("log", "-1", "--pretty=%B");
    bumpType = detectBumpTypeFromMessage(commitMsg);
  }

  const nextVersion = computeNextVersion(currentVersion, bumpType);
  applyVersionToFiles(nextVersion);

  if (isPostCommit) {
    try {
      fs.writeFileSync(LOCK_FILE, String(process.pid), "utf8");
      git("add", "--", ...FILES_TO_UPDATE);
      execFileSync("git", ["commit", "--amend", "--no-edit", "--no-verify"], {
        cwd: ROOT_DIR,
        env: { ...process.env, GL_SKIP_VERSION_BUMP: "1" },
        stdio: "ignore",
      });
      console.log(`[auto-version] v${currentVersion} -> v${nextVersion} (${bumpType})`);
    } finally {
      try {
        if (fs.existsSync(LOCK_FILE)) fs.unlinkSync(LOCK_FILE);
      } catch {}
    }
  } else {
    console.log(`[version] v${currentVersion} -> v${nextVersion} (${bumpType})`);
  }
}

main();
