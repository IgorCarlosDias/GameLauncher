const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  crc32,
  shouldIgnoreDir,
  shouldIgnoreFile,
  scanSaveDirectory,
  computeSaveSignature,
  createZipBuffer,
  extractZipBuffer,
  resolveSafeExtractPath,
} = require("../lib/zipArchive");

const { isNonSteamGame, validateSavePath } = require("../services/saveBackupService");

describe("zipArchive - Compressão, Hash e Segurança Zip-Slip", () => {
  it("calcula CRC-32 padrão IEEE 802.3 corretamente", () => {
    const crc = crc32(Buffer.from("123456789", "utf8"));
    assert.equal(crc, 0xcbf43926);
  });

  it("ignora diretórios de crash/cache/logs e arquivos temporários", () => {
    assert.equal(shouldIgnoreDir("CrashDumps"), true);
    assert.equal(shouldIgnoreDir("Screenshots"), true);
    assert.equal(shouldIgnoreDir("CollectedPSOs"), true);
    assert.equal(shouldIgnoreDir("SaveGames"), false);

    assert.equal(shouldIgnoreFile("UEMinidump.dmp"), true);
    assert.equal(shouldIgnoreFile("StageAPI.log"), true);
    assert.equal(shouldIgnoreFile("desktop.ini"), true);
    assert.equal(shouldIgnoreFile("slot_01.sav"), false);
    assert.equal(shouldIgnoreFile("ghost_1_01.sav", { excludeReplaysAndGhosts: true }), true);
    assert.equal(shouldIgnoreFile("global1.sav", { excludeReplaysAndGhosts: true }), false);
  });

  it("compacta e extrai estrutura completa com nomes UTF-8 e colchetes preservando conteúdo", () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "gl-save-test-"));
    const srcDir = path.join(tmpBase, "src [0100B3F000BE2000]");
    const dstDir = path.join(tmpBase, "restored");

    try {
      fs.mkdirSync(path.join(srcDir, "slot_é_1", "nested"), { recursive: true });
      fs.mkdirSync(path.join(srcDir, "CrashDumps"), { recursive: true });

      const saveA = Buffer.from("Progresso do Jogador — Nível 99\n".repeat(40), "utf8");
      const saveB = Buffer.from([0x00, 0xff, 0x10, 0x20, 0x7f, 0x80, 0xfe]);

      fs.writeFileSync(path.join(srcDir, "profile.dat"), saveA);
      fs.writeFileSync(path.join(srcDir, "slot_é_1", "nested", "save [01].bin"), saveB);
      // Deve ser ignorado automaticamente:
      fs.writeFileSync(path.join(srcDir, "CrashDumps", "crash.dmp"), Buffer.alloc(1024, 0xaa));
      fs.writeFileSync(path.join(srcDir, "debug.log"), "log ignorado");

      const scan = scanSaveDirectory(srcDir);
      assert.equal(scan.fileCount, 2);

      const sigBefore = computeSaveSignature(srcDir);
      assert.ok(sigBefore.hash);

      const zip = createZipBuffer(srcDir);
      assert.equal(zip.fileCount, 2);
      assert.equal(zip.hash, sigBefore.hash);
      assert.ok(zip.compressedSize > 22);

      const extracted = extractZipBuffer(zip.buffer, dstDir);
      assert.equal(extracted.restoredFiles, 2);

      assert.deepEqual(fs.readFileSync(path.join(dstDir, "profile.dat")), saveA);
      assert.deepEqual(
        fs.readFileSync(path.join(dstDir, "slot_é_1", "nested", "save [01].bin")),
        saveB
      );
      assert.equal(fs.existsSync(path.join(dstDir, "CrashDumps")), false);

      const sigAfter = computeSaveSignature(dstDir);
      assert.equal(sigAfter.hash, sigBefore.hash);
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it("bloqueia tentativas de Path Traversal (Zip-Slip)", () => {
    const base = path.join(os.tmpdir(), "safe-extract-root");
    assert.throws(() => resolveSafeExtractPath(base, "../evil.dll"), /insegura|bloqueada/i);
    assert.throws(() => resolveSafeExtractPath(base, "sub/../../outside.exe"), /insegura|bloqueada/i);
    assert.throws(() => resolveSafeExtractPath(base, "C:/Windows/system32/cmd.exe"), /insegura|bloqueada/i);
  });
});

describe("saveBackupService - Validações de Jogo e Diretório", () => {
  it("identifica jogos não-Steam corretamente", () => {
    assert.equal(isNonSteamGame({ extension: ".lnk" }), true);
    assert.equal(isNonSteamGame({ extension: ".exe" }), true);
    assert.equal(isNonSteamGame({ extension: ".url" }), false);
  });

  it("bloqueia pastas raiz perigosas e aceita subpastas específicas de save", () => {
    assert.equal(validateSavePath("C:\\").valid, false);
    assert.equal(validateSavePath("C:\\Windows\\System32").valid, false);
    assert.equal(validateSavePath(process.env.USERPROFILE).valid, false);
    assert.equal(
      validateSavePath(path.join(os.tmpdir(), "GameLauncherTestSave", "MyGame")).valid,
      true
    );
  });
});
