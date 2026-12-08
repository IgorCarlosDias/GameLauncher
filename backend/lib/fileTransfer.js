const fs = require("fs");
const os = require("os");
const path = require("path");

const WINDOWS_RESERVED_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
]);

const BLOCKED_UPLOAD_EXTENSIONS = new Set([
  ".exe",
  ".bat",
  ".cmd",
  ".ps1",
  ".psm1",
  ".psd1",
  ".lnk",
  ".vbs",
  ".vbe",
  ".js",
  ".jse",
  ".wsf",
  ".wsh",
  ".scr",
  ".msi",
  ".msp",
  ".mst",
  ".com",
  ".pif",
  ".reg",
  ".hta",
  ".cpl",
  ".dll",
  ".sys",
  ".jar",
]);

function isBlockedUploadExtension(filename) {
  const clean = String(filename || "").trim().toLowerCase();
  const ext = path.extname(clean);
  return Boolean(ext && BLOCKED_UPLOAD_EXTENSIONS.has(ext));
}

function getDefaultUploadFolder() {
  return path.join(os.homedir(), "Downloads", "GameLauncher");
}

function resolveUploadFolder(configuredPath = "") {
  const candidate = String(configuredPath || process.env.UPLOAD_FOLDER || "").trim();
  if (!candidate) {
    return getDefaultUploadFolder();
  }
  return path.resolve(candidate);
}

function sanitizeUploadFilename(rawName) {
  let name = String(rawName || "").trim();
  try {
    name = decodeURIComponent(name);
  } catch {
    // Mantém original se não for URI-encoded válido
  }

  // Remove qualquer caminho (Unix ou Windows) e mantém apenas o basename
  name = name.replace(/\\/g, "/");
  name = path.posix.basename(name);

  // Remove caracteres de controle e caracteres proibidos no Windows
  name = name.replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, "_");

  // Remove pontos e espaços no início/fim
  name = name.replace(/^[\s.]+|[\s.]+$/g, "");

  if (!name) {
    return "arquivo.bin";
  }

  const ext = path.extname(name);
  let base = ext ? name.slice(0, -ext.length) : name;

  if (WINDOWS_RESERVED_NAMES.has(base.toUpperCase())) {
    base = `_${base}`;
  }

  // Limita o nome total a 180 caracteres preservando a extensão
  const maxBaseLen = Math.max(1, 180 - ext.length);
  if (base.length > maxBaseLen) {
    base = base.slice(0, maxBaseLen);
  }

  const finalName = `${base}${ext}`.trim();
  return finalName || "arquivo.bin";
}

function resolveUniqueFilePath(destDir, safeFilename) {
  const ext = path.extname(safeFilename);
  const base = ext ? safeFilename.slice(0, -ext.length) : safeFilename;

  let candidateName = safeFilename;
  let candidatePath = path.join(destDir, candidateName);
  let counter = 1;

  while (fs.existsSync(candidatePath) && counter < 10000) {
    candidateName = `${base} (${counter})${ext}`;
    candidatePath = path.join(destDir, candidateName);
    counter += 1;
  }

  if (fs.existsSync(candidatePath)) {
    throw new Error("Não foi possível gerar um nome de arquivo único sem sobrescrever.");
  }

  return {
    fileName: candidateName,
    filePath: candidatePath,
  };
}

module.exports = {
  BLOCKED_UPLOAD_EXTENSIONS,
  isBlockedUploadExtension,
  getDefaultUploadFolder,
  resolveUploadFolder,
  sanitizeUploadFilename,
  resolveUniqueFilePath,
};
