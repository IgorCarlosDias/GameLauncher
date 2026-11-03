// Compactador e extrator ZIP puro em Node.js (PKZIP DEFLATE / STORE com suporte UTF-8 e proteção Zip-Slip).
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

// Diretórios temporários/cache/logs/crashes ignorados automaticamente ao fazer backup de saves
const IGNORED_DIR_NAMES = new Set([
  "crashdumps",
  "crashes",
  "crashreportclient",
  "logs",
  "log",
  "screenshots",
  "shadercache",
  "pipelinecache",
  "pipelinecaches",
  "collectedpsos",
  "d3dshader",
  "compute_cache",
  "webcache",
  "webcache_4430",
  "gpucache",
  "code cache",
  "dawncache",
  "blob_storage",
  "cache",
  "temp",
  "tmp",
  ".backup_pre_restore",
]);

// Extensões de arquivos transitórios/caches/dumps que não são saves
const IGNORED_FILE_EXTENSIONS = new Set([
  ".dmp",
  ".mdmp",
  ".log",
  ".upipelinecache",
  ".ushadercache",
  ".tmp",
  ".lock",
]);

// Tabela pré-computada de CRC-32 (IEEE 802.3)
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dateToDos(dateObj) {
  const d = dateObj instanceof Date && !Number.isNaN(dateObj.getTime()) ? dateObj : new Date();
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = Math.floor(d.getSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function shouldIgnoreDir(dirName) {
  const lower = String(dirName || "").trim().toLowerCase();
  return !lower || IGNORED_DIR_NAMES.has(lower);
}

function shouldIgnoreFile(fileName, options = {}) {
  const lower = String(fileName || "").trim().toLowerCase();
  if (!lower || lower === "desktop.ini" || lower === "thumbs.db") return true;
  const ext = path.extname(lower);
  if (IGNORED_FILE_EXTENSIONS.has(ext)) return true;

  // Opcional: ignora replays/ghosts pesados (ex.: TEKKEN 8 guarda 200MB de ghosts/replays de IA junto ao save)
  if (options.excludeReplaysAndGhosts) {
    if (/^(ghost_\d+_\d+|replay_game_no\d+)\.sav$/i.test(lower)) {
      return true;
    }
  }
  return false;
}

/**
 * Varre recursivamente uma pasta de save (ou arquivo único) retornando metadados dos arquivos válidos.
 */
function scanSaveDirectory(targetPath, options = {}) {
  if (!targetPath || typeof targetPath !== "string") {
    return { exists: false, files: [], totalSize: 0, fileCount: 0, latestMtimeMs: 0 };
  }

  let resolved;
  try {
    resolved = path.resolve(targetPath);
    if (!fs.existsSync(resolved)) {
      return { exists: false, files: [], totalSize: 0, fileCount: 0, latestMtimeMs: 0 };
    }
  } catch {
    return { exists: false, files: [], totalSize: 0, fileCount: 0, latestMtimeMs: 0 };
  }

  const maxFiles = options.maxFiles || 5000;
  const files = [];
  let totalSize = 0;
  let latestMtimeMs = 0;

  let rootStat;
  try {
    rootStat = fs.statSync(resolved);
  } catch {
    return { exists: false, files: [], totalSize: 0, fileCount: 0, latestMtimeMs: 0 };
  }

  if (rootStat.isFile()) {
    const base = path.basename(resolved);
    if (!shouldIgnoreFile(base, options)) {
      files.push({
        fullPath: resolved,
        relPath: base,
        size: rootStat.size,
        mtimeMs: rootStat.mtimeMs || 0,
      });
      totalSize = rootStat.size;
      latestMtimeMs = rootStat.mtimeMs || 0;
    }
    return { exists: true, isSingleFile: true, files, totalSize, fileCount: files.length, latestMtimeMs };
  }

  function walk(currentDir, relPrefix) {
    if (files.length >= maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const ent of entries) {
      if (files.length >= maxFiles) break;
      const full = path.join(currentDir, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;

      if (ent.isDirectory()) {
        if (shouldIgnoreDir(ent.name)) continue;
        walk(full, rel);
      } else if (ent.isFile()) {
        if (shouldIgnoreFile(ent.name, options)) continue;
        try {
          const st = fs.statSync(full);
          files.push({
            fullPath: full,
            relPath: rel,
            size: st.size,
            mtimeMs: st.mtimeMs || 0,
          });
          totalSize += st.size;
          if (st.mtimeMs > latestMtimeMs) latestMtimeMs = st.mtimeMs;
        } catch {
          // Ignora arquivos bloqueados/removidos durante a leitura
        }
      }
    }
  }

  walk(resolved, "");

  return {
    exists: true,
    isSingleFile: false,
    files,
    totalSize,
    fileCount: files.length,
    latestMtimeMs,
  };
}

/**
 * Calcula hash determinístico SHA-256 do conteúdo de todos os arquivos de save da pasta.
 */
function computeSaveSignature(targetPath, options = {}) {
  const scan = scanSaveDirectory(targetPath, options);
  if (!scan.exists || scan.fileCount === 0) {
    return {
      exists: scan.exists,
      fileCount: 0,
      totalSize: 0,
      latestMtimeMs: 0,
      hash: null,
    };
  }

  const hash = crypto.createHash("sha256");
  for (const f of scan.files) {
    const content = fs.readFileSync(f.fullPath);
    const fileDigest = crypto.createHash("sha256").update(content).digest("hex");
    hash.update(`${f.relPath}|${content.length}|${fileDigest}\n`, "utf8");
  }

  return {
    exists: true,
    fileCount: scan.fileCount,
    totalSize: scan.totalSize,
    latestMtimeMs: scan.latestMtimeMs,
    hash: hash.digest("hex"),
  };
}

/**
 * Cria um arquivo .zip padrão em memória a partir de uma pasta de save.
 */
function createZipBuffer(targetPath, options = {}) {
  const maxUncompressedBytes = options.maxUncompressedBytes || 300 * 1024 * 1024; // 300 MB limite de segurança

  let scan = scanSaveDirectory(targetPath, options);
  if (!scan.exists) {
    throw new Error(`Pasta de save não encontrada: ${targetPath}`);
  }
  if (scan.fileCount === 0) {
    throw new Error("A pasta de save está vazia (nenhum arquivo de progresso encontrado).");
  }

  // Se ultrapassar 50 MB por conta de ghosts/replays de jogos como TEKKEN 8, filtra automaticamente replays/ghosts
  if (scan.totalSize > 50 * 1024 * 1024 && options.excludeReplaysAndGhosts === undefined) {
    const trimmedScan = scanSaveDirectory(targetPath, { ...options, excludeReplaysAndGhosts: true });
    if (trimmedScan.fileCount > 0 && trimmedScan.totalSize < scan.totalSize) {
      scan = trimmedScan;
    }
  }

  if (scan.totalSize > maxUncompressedBytes) {
    const mb = (scan.totalSize / (1024 * 1024)).toFixed(1);
    const maxMb = (maxUncompressedBytes / (1024 * 1024)).toFixed(0);
    throw new Error(
      `Pasta selecionada é muito grande (${mb} MB, limite ${maxMb} MB). Verifique se apontou apenas para a subpasta de saves.`
    );
  }

  const localParts = [];
  const centralParts = [];
  let localOffset = 0;
  let uncompressedSize = 0;
  const sigHash = crypto.createHash("sha256");

  for (const file of scan.files) {
    const rawData = fs.readFileSync(file.fullPath);
    uncompressedSize += rawData.length;

    const fileSha = crypto.createHash("sha256").update(rawData).digest("hex");
    sigHash.update(`${file.relPath}|${rawData.length}|${fileSha}\n`, "utf8");

    const fileCrc = crc32(rawData);
    const nameBuf = Buffer.from(file.relPath.replace(/\\/g, "/"), "utf8");
    const { dosTime, dosDate } = dateToDos(new Date(file.mtimeMs || Date.now()));

    // Tenta comprimir com DEFLATE; se não reduzir tamanho (ex.: save criptografado), usa STORE (0)
    let method = 0;
    let payload = rawData;
    if (rawData.length > 64) {
      // Amostra rápida nos primeiros 32 KB para evitar gastar CPU em arquivos grandes criptografados/alta entropia
      let worthDeflating = true;
      if (rawData.length > 256 * 1024) {
        const sample = zlib.deflateRawSync(rawData.subarray(0, 32768), { level: 1 });
        if (sample.length >= 32400) {
          worthDeflating = false;
        }
      }
      if (worthDeflating) {
        const deflated = zlib.deflateRawSync(rawData, { level: 6 });
        if (deflated.length < rawData.length) {
          method = 8;
          payload = deflated;
        }
      }
    }

    // Bit 11 (0x0800) = UTF-8 filename encoding
    const flags = 0x0800;

    // Local File Header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed (2.0)
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(fileCrc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localParts.push(localHeader, nameBuf, payload);

    // Central Directory File Header (46 bytes + name)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(fileCrc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk number
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(localOffset, 42); // relative offset

    centralParts.push(centralHeader, nameBuf);

    localOffset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuffer = Buffer.concat(centralParts);

  // End of Central Directory Record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // central dir start disk
  eocd.writeUInt16LE(scan.files.length, 8);
  eocd.writeUInt16LE(scan.files.length, 10);
  eocd.writeUInt32LE(centralDirBuffer.length, 12);
  eocd.writeUInt32LE(localOffset, 16);
  eocd.writeUInt16LE(0, 20); // comment len

  const zipBuffer = Buffer.concat([...localParts, centralDirBuffer, eocd]);

  return {
    buffer: zipBuffer,
    fileCount: scan.files.length,
    uncompressedSize,
    compressedSize: zipBuffer.length,
    hash: sigHash.digest("hex"),
  };
}

/**
 * Localiza o End of Central Directory (EOCD) no final do buffer ZIP.
 */
function findEocdOffset(buf) {
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      return i;
    }
  }
  return -1;
}

/**
 * Valida caminho interno de entrada do ZIP prevenindo Path Traversal (Zip-Slip).
 */
function resolveSafeExtractPath(baseDir, entryName) {
  const sanitized = String(entryName || "").replace(/\\/g, "/");
  if (
    !sanitized ||
    sanitized.startsWith("/") ||
    /^[a-zA-Z]:/.test(sanitized) ||
    sanitized.split("/").some((part) => part === "..")
  ) {
    throw new Error(`Entrada inválida ou insegura no arquivo ZIP: ${entryName}`);
  }

  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, sanitized);
  const baseWithSep = resolvedBase.endsWith(path.sep) ? resolvedBase : resolvedBase + path.sep;

  if (!resolvedTarget.startsWith(baseWithSep)) {
    throw new Error(`Tentativa de escrita fora da pasta de destino bloqueada: ${entryName}`);
  }

  return resolvedTarget;
}

/**
 * Extrai um Buffer .zip para o diretório de destino validando CRC-32 e prevenindo Zip-Slip.
 */
function extractZipBuffer(zipBuffer, destinationDir) {
  if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length < 22) {
    throw new Error("Arquivo de backup ZIP inválido ou corrompido.");
  }

  const eocdOffset = findEocdOffset(zipBuffer);
  if (eocdOffset < 0) {
    throw new Error("Assinatura EOCD não encontrada no arquivo ZIP.");
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const centralDirSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  if (centralDirOffset + centralDirSize > zipBuffer.length) {
    throw new Error("Diretório central do ZIP truncado ou corrompido.");
  }

  // Primeiro passo: valida e descomprime todas as entradas em memória antes de sobrescrever arquivos locais
  const extractedEntries = [];
  let ptr = centralDirOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (ptr + 46 > zipBuffer.length || zipBuffer.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error("Cabeçalho de entrada central do ZIP inválido.");
    }

    const method = zipBuffer.readUInt16LE(ptr + 10);
    const expectedCrc = zipBuffer.readUInt32LE(ptr + 16);
    const compSize = zipBuffer.readUInt32LE(ptr + 20);
    const uncompSize = zipBuffer.readUInt32LE(ptr + 24);
    const nameLen = zipBuffer.readUInt16LE(ptr + 28);
    const extraLen = zipBuffer.readUInt16LE(ptr + 30);
    const commentLen = zipBuffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(ptr + 42);

    const entryName = zipBuffer.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf8");
    ptr += 46 + nameLen + extraLen + commentLen;

    // Ignora entradas de diretório vazias
    if (entryName.endsWith("/")) continue;

    const targetFilePath = resolveSafeExtractPath(destinationDir, entryName);

    if (localHeaderOffset + 30 > zipBuffer.length || zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Cabeçalho local inválido no ZIP para: ${entryName}`);
    }

    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;

    if (dataEnd > zipBuffer.length) {
      throw new Error(`Dados truncados no ZIP para: ${entryName}`);
    }

    const compSlice = zipBuffer.subarray(dataStart, dataEnd);
    let rawData;
    if (method === 0) {
      rawData = Buffer.from(compSlice);
    } else if (method === 8) {
      rawData = zlib.inflateRawSync(compSlice);
    } else {
      throw new Error(`Método de compressão ZIP não suportado (${method}) em: ${entryName}`);
    }

    if (rawData.length !== uncompSize) {
      throw new Error(`Tamanho descomprimido divergente em: ${entryName}`);
    }

    const actualCrc = crc32(rawData);
    if (actualCrc !== expectedCrc) {
      throw new Error(`Falha de integridade CRC-32 ao extrair: ${entryName}`);
    }

    extractedEntries.push({ targetFilePath, rawData });
  }

  // Segundo passo: grava os arquivos validados no disco
  fs.mkdirSync(destinationDir, { recursive: true });
  let writtenBytes = 0;

  for (const item of extractedEntries) {
    fs.mkdirSync(path.dirname(item.targetFilePath), { recursive: true });
    fs.writeFileSync(item.targetFilePath, item.rawData);
    writtenBytes += item.rawData.length;
  }

  return {
    restoredFiles: extractedEntries.length,
    restoredBytes: writtenBytes,
  };
}

module.exports = {
  crc32,
  shouldIgnoreDir,
  shouldIgnoreFile,
  scanSaveDirectory,
  computeSaveSignature,
  createZipBuffer,
  extractZipBuffer,
  resolveSafeExtractPath,
};
