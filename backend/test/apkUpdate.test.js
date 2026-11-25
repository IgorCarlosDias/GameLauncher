const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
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
} = require("../lib/apkUpdate");

describe("apkUpdate semver & filename helpers", () => {
  test("normaliza versões com e sem prefixo v", () => {
    assert.equal(normalizeVersion("v1.15.0"), "1.15.0");
    assert.equal(normalizeVersion("1.14.2"), "1.14.2");
    assert.equal(normalizeVersion("  v2.0.1  "), "2.0.1");
    assert.equal(normalizeVersion("../1.0.0"), null);
    assert.equal(normalizeVersion("1.14"), null);
    assert.equal(normalizeVersion(""), null);
  });

  test("calcula versionCode compatível com bump-version.js", () => {
    assert.equal(versionToCode("1.14.0"), 11400);
    assert.equal(versionToCode("v1.15.2"), 11502);
    assert.equal(versionToCode("2.0.0"), 20000);
    assert.equal(versionToCode("invalid"), 0);
  });

  test("compara versões SemVer corretamente", () => {
    assert.ok(compareSemver("1.15.0", "1.14.9") > 0);
    assert.ok(compareSemver("2.0.0", "1.99.99") > 0);
    assert.equal(compareSemver("v1.14.0", "1.14.0"), 0);
    assert.ok(compareSemver("1.14.0", "1.14.1") < 0);
    assert.equal(isNewerVersion("1.15.0", "1.14.0"), true);
    assert.equal(isNewerVersion("1.14.0", "1.14.0"), false);
    assert.equal(isNewerVersion("1.13.9", "1.14.0"), false);
  });

  test("valida e analisa nomes de arquivo APK de release", () => {
    assert.equal(buildApkFileName("v1.15.0"), "GameLauncher-v1.15.0-android.apk");
    assert.equal(buildApkFileName("bad"), null);
    assert.equal(parseApkFilename("GameLauncher-v1.15.0-android.apk"), "1.15.0");
    assert.equal(parseApkFilename("GameLauncher-v1.15.0-android-debug.apk"), null);
    assert.equal(parseApkFilename("other.apk"), null);
  });

  test("extrai hash SHA-256 de arquivo .sha256", () => {
    const hash = "a".repeat(64);
    assert.equal(parseSha256Content(`${hash}  GameLauncher-v1.15.0-android.apk\n`), hash);
    assert.equal(parseSha256Content(`${hash.toUpperCase()}  file.apk`), hash);
    assert.equal(parseSha256Content("invalido"), null);
  });

  test("impede path traversal em resolveSafeDistFile", () => {
    const base = path.join(os.tmpdir(), "gl-dist-test");
    assert.equal(
      resolveSafeDistFile(base, "GameLauncher-v1.15.0-android.apk"),
      path.resolve(base, "GameLauncher-v1.15.0-android.apk")
    );
    assert.equal(resolveSafeDistFile(base, "../secret.txt"), null);
    assert.equal(resolveSafeDistFile(base, "sub/file.apk"), null);
    assert.equal(resolveSafeDistFile(base, "..\\secret.txt"), null);
  });
});

describe("findLatestLocalApk & mergeReleaseCandidates", () => {
  test("encontra a maior versão SemVer e lê .sha256 na pasta dist-release", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gl-apk-upd-"));
    try {
      const hash15 = "b".repeat(64);
      fs.writeFileSync(path.join(tmpDir, "GameLauncher-v1.9.0-android.apk"), "apk9");
      fs.writeFileSync(path.join(tmpDir, "GameLauncher-v1.15.0-android.apk"), "apk15-content");
      fs.writeFileSync(
        path.join(tmpDir, "GameLauncher-v1.15.0-android.apk.sha256"),
        `${hash15}  GameLauncher-v1.15.0-android.apk`
      );
      fs.writeFileSync(path.join(tmpDir, "GameLauncher-v1.14.0-android.apk"), "apk14");
      fs.writeFileSync(path.join(tmpDir, "GameLauncher-v1.16.0-android-debug.apk"), "debug");

      const latest = findLatestLocalApk(tmpDir);
      assert.ok(latest);
      assert.equal(latest.version, "1.15.0");
      assert.equal(latest.versionCode, 11500);
      assert.equal(latest.sizeBytes, 13);
      assert.equal(latest.sha256, hash15);
      assert.equal(latest.source, "local");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("mescla release local e GitHub priorizando maior versão e notas remotas", () => {
    const local = {
      version: "1.15.0",
      versionCode: 11500,
      fileName: "GameLauncher-v1.15.0-android.apk",
      filePath: "/tmp/GameLauncher-v1.15.0-android.apk",
      sizeBytes: 3800000,
      sha256: "c".repeat(64),
      publishedAt: "2026-11-25T20:00:00Z",
      source: "local",
    };
    const sameGh = {
      version: "1.15.0",
      versionCode: 11500,
      fileName: "GameLauncher-v1.15.0-android.apk",
      releaseTitle: "GameLauncher v1.15.0",
      releaseNotes: "- Auto-updater nativo",
      releaseUrl: "https://github.com/IgorCarlosDias/GameLauncher/releases/tag/v1.15.0",
      publishedAt: "2026-11-25T20:05:00Z",
      source: "github",
    };
    const newerGh = {
      ...sameGh,
      version: "1.16.0",
      versionCode: 11600,
      fileName: "GameLauncher-v1.16.0-android.apk",
      releaseTitle: "GameLauncher v1.16.0",
    };

    const mergedSame = mergeReleaseCandidates(local, sameGh);
    assert.equal(mergedSame.source, "local+github");
    assert.equal(mergedSame.releaseNotes, "- Auto-updater nativo");
    assert.equal(mergedSame.sha256, "c".repeat(64));

    const mergedNewer = mergeReleaseCandidates(local, newerGh);
    assert.equal(mergedNewer.version, "1.16.0");
    assert.equal(mergedNewer.source, "github");
    assert.equal(mergedNewer.localCached, false);
  });

  test("sanitiza e trunca release notes longas", () => {
    const longText = "a".repeat(200);
    assert.equal(sanitizeReleaseNotes("  linha 1\r\nlinha 2  "), "linha 1\nlinha 2");
    assert.ok(sanitizeReleaseNotes(longText, 50).length <= 52);
  });
});
