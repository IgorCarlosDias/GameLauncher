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

  return {
    fileName: candidateName,
    filePath: candidatePath,
  };
}

module.exports = {
  getDefaultUploadFolder,
  resolveUploadFolder,
  sanitizeUploadFilename,
  resolveUniqueFilePath,
};
