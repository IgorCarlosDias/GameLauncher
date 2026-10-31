// Decodificadores puros de arquivos de conquistas (Steam oficial e emuladores).
// Sem dependências de banco/rede para permitir testes unitários isolados.

/**
 * Decodificador de arquivos VDF binários da Steam (UserGameStats*.bin)
 */
function parseBinaryVDF(buffer) {
  let offset = 0;

  function readString() {
    const start = offset;
    while (offset < buffer.length && buffer[offset] !== 0) {
      offset++;
    }
    const str = buffer.toString("utf8", start, offset);
    offset++; // Pula byte nulo
    return str;
  }

  function parseObject() {
    const obj = {};
    while (offset < buffer.length) {
      const type = buffer[offset++];
      if (type === 0x08) {
        break; // Fim do objeto
      }
      const key = readString();
      if (type === 0x00) {
        obj[key] = parseObject();
      } else if (type === 0x01) {
        obj[key] = readString();
      } else if (type === 0x02) {
        obj[key] = buffer.readInt32LE(offset);
        offset += 4;
      } else if (type === 0x03) {
        obj[key] = buffer.readFloatLE(offset);
        offset += 4;
      } else if (type === 0x04) {
        offset += 4;
      } else if (type === 0x05) {
        const start = offset;
        while (offset + 1 < buffer.length && !(buffer[offset] === 0 && buffer[offset + 1] === 0)) {
          offset += 2;
        }
        obj[key] = buffer.toString("utf16le", start, offset);
        offset += 2;
      } else if (type === 0x06) {
        offset += 4;
      } else if (type === 0x07) {
        obj[key] = buffer.readBigUInt64LE(offset).toString();
        offset += 8;
      } else {
        break;
      }
    }
    return obj;
  }

  return parseObject();
}

/**
 * Decodificador de arquivos INI de emuladores (CODEX, RUNE, EMPRESS, FLT, etc.)
 */
function parseEmulatorIni(content) {
  const achievements = new Map();
  const lines = String(content ?? "").split(/\r?\n/);
  let currentSection = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;

    const sectionMatch = line.match(/^\[(.*)\]$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim();
      continue;
    }

    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();

    // Se a seção atual for o identificador da conquista (ex.: [ACH_0001], [ACH_103])
    if (
      currentSection &&
      !["Achievements", "SteamAchievements", "Settings", "Stats", "General", "DLC"].includes(currentSection)
    ) {
      const achName = currentSection;
      const existing = achievements.get(achName) || { achieved: 0, unlockTime: 0 };
      if (key.toLowerCase() === "achieved") {
        existing.achieved = val === "1" || val.toLowerCase() === "true" ? 1 : 0;
      } else if (key.toLowerCase() === "unlocktime") {
        existing.unlockTime = Number(val) || 0;
      }
      achievements.set(achName, existing);
    } else {
      // Formato em lista sob [Achievements] ou [Stats]
      if (key.toLowerCase().startsWith("ach_time_")) {
        const achName = key.slice(9);
        const existing = achievements.get(achName) || { achieved: 1, unlockTime: 0 };
        existing.unlockTime = Number(val) || 0;
        achievements.set(achName, existing);
      } else if (val === "1" || val.toLowerCase() === "true") {
        const existing = achievements.get(key) || { achieved: 1, unlockTime: 0 };
        existing.achieved = 1;
        achievements.set(key, existing);
      }
    }
  }

  return achievements;
}

/**
 * Decodificador de arquivos JSON de emuladores (Goldberg, Tenoke, etc.)
 */
function parseEmulatorJson(content) {
  const achievements = new Map();
  try {
    const parsed = JSON.parse(content);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === "string") {
          achievements.set(item, { achieved: 1, unlockTime: 0 });
        } else if (item?.name || item?.id) {
          const isEarned = Boolean(item.earned || item.achieved || item.unlocked);
          achievements.set(item.name || item.id, {
            achieved: isEarned ? 1 : 0,
            unlockTime: Number(item.earned_time || item.unlock_time || item.time || 0),
          });
        }
      }
    } else if (typeof parsed === "object" && parsed !== null) {
      for (const [key, val] of Object.entries(parsed)) {
        if (typeof val === "boolean") {
          achievements.set(key, { achieved: val ? 1 : 0, unlockTime: 0 });
        } else if (typeof val === "number") {
          achievements.set(key, { achieved: val > 0 ? 1 : 0, unlockTime: val > 1000000 ? val : 0 });
        } else if (typeof val === "object" && val !== null) {
          const isEarned = Boolean(val.earned || val.achieved || val.unlocked || val.earned === 1 || val.achieved === 1);
          achievements.set(key, {
            achieved: isEarned ? 1 : 0,
            unlockTime: Number(val.earned_time || val.unlock_time || val.time || 0),
          });
        }
      }
    }
  } catch {
    // Silencia se formato não for JSON esperado
  }
  return achievements;
}

module.exports = {
  parseBinaryVDF,
  parseEmulatorIni,
  parseEmulatorJson,
};
