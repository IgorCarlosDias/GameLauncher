const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  getDefaultUploadFolder,
  resolveUploadFolder,
  sanitizeUploadFilename,
  resolveUniqueFilePath,
} = require("../lib/fileTransfer");

test("sanitizeUploadFilename remove path traversal e caracteres inválidos do Windows", () => {
  assert.equal(sanitizeUploadFilename("../../etc/passwd"), "passwd");
  assert.equal(sanitizeUploadFilename("C:\\Users\\test\\foto:1?.jpg"), "foto_1_.jpg");
  assert.equal(sanitizeUploadFilename("CON.txt"), "_CON.txt");
  assert.equal(sanitizeUploadFilename("   "), "arquivo.bin");
  assert.equal(sanitizeUploadFilename("relat%C3%B3rio%20final.pdf"), "relatório final.pdf");
});

test("resolveUploadFolder usa padrão quando vazio e resolve caminho customizado", () => {
  const prev = process.env.UPLOAD_FOLDER;
  delete process.env.UPLOAD_FOLDER;
  try {
    assert.equal(resolveUploadFolder(""), getDefaultUploadFolder());
    assert.equal(resolveUploadFolder("D:\\MeusArquivos"), path.resolve("D:\\MeusArquivos"));
  } finally {
    if (prev !== undefined) process.env.UPLOAD_FOLDER = prev;
  }
});

test("resolveUniqueFilePath evita sobrescrever arquivos existentes", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gl-upload-test-"));
  try {
    const first = resolveUniqueFilePath(tmpDir, "foto.jpg");
    assert.equal(first.fileName, "foto.jpg");
    fs.writeFileSync(first.filePath, "a");

    const second = resolveUniqueFilePath(tmpDir, "foto.jpg");
    assert.equal(second.fileName, "foto (1).jpg");
    fs.writeFileSync(second.filePath, "b");

    const third = resolveUniqueFilePath(tmpDir, "foto.jpg");
    assert.equal(third.fileName, "foto (2).jpg");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
