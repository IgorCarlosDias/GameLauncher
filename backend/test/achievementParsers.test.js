const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const { parseBinaryVDF, parseEmulatorIni, parseEmulatorJson } = require("../lib/achievementParsers");

describe("parseEmulatorIni", () => {
  test("formato por seção (CODEX / RUNE): [ACH_X] Achieved/UnlockTime", () => {
    const ini = [
      "[Steam]",
      "AppId=123",
      "",
      "[ACH_WIN_ONE_GAME]",
      "Achieved=1",
      "UnlockTime=1700000000",
      "",
      "[ACH_LOCKED]",
      "Achieved=0",
      "UnlockTime=0",
    ].join("\r\n");

    const map = parseEmulatorIni(ini);
    assert.deepEqual(map.get("ACH_WIN_ONE_GAME"), { achieved: 1, unlockTime: 1700000000 });
    assert.deepEqual(map.get("ACH_LOCKED"), { achieved: 0, unlockTime: 0 });
  });

  test("aceita 'true' como desbloqueado e ignora comentários", () => {
    const map = parseEmulatorIni("; comentário\n# outro\n[ACH_A]\nachieved=true\n");
    assert.equal(map.get("ACH_A").achieved, 1);
  });

  test("formato em lista sob [Achievements] / [SteamAchievements]", () => {
    const ini = "[SteamAchievements]\nACH_A=1\nACH_B=0\n";
    const map = parseEmulatorIni(ini);
    assert.deepEqual(map.get("ACH_A"), { achieved: 1, unlockTime: 0 });
    assert.equal(map.has("ACH_B"), false);
  });

  test("formato stats.ini com ach_time_<nome>", () => {
    const map = parseEmulatorIni("[Stats]\nach_time_BOSS_1=1699999999\n");
    assert.deepEqual(map.get("BOSS_1"), { achieved: 1, unlockTime: 1699999999 });
  });

  test("conteúdo vazio retorna mapa vazio", () => {
    assert.equal(parseEmulatorIni("").size, 0);
  });
});

describe("parseEmulatorJson", () => {
  test("formato Goldberg: objeto { nome: { earned, earned_time } }", () => {
    const json = JSON.stringify({
      ACH_A: { earned: true, earned_time: 1700000000 },
      ACH_B: { earned: false, earned_time: 0 },
    });
    const map = parseEmulatorJson(json);
    assert.deepEqual(map.get("ACH_A"), { achieved: 1, unlockTime: 1700000000 });
    assert.deepEqual(map.get("ACH_B"), { achieved: 0, unlockTime: 0 });
  });

  test("valores booleanos e numéricos (timestamp vs flag)", () => {
    const map = parseEmulatorJson(JSON.stringify({ A: true, B: false, C: 1, D: 1700000000, E: 0 }));
    assert.deepEqual(map.get("A"), { achieved: 1, unlockTime: 0 });
    assert.deepEqual(map.get("B"), { achieved: 0, unlockTime: 0 });
    assert.deepEqual(map.get("C"), { achieved: 1, unlockTime: 0 });
    assert.deepEqual(map.get("D"), { achieved: 1, unlockTime: 1700000000 });
    assert.deepEqual(map.get("E"), { achieved: 0, unlockTime: 0 });
  });

  test("formato array: strings e objetos com name/id", () => {
    const json = JSON.stringify([
      "ACH_STR",
      { name: "ACH_OBJ", achieved: 1, unlock_time: 123 },
      { id: "ACH_ID", unlocked: false },
      { semNome: true },
    ]);
    const map = parseEmulatorJson(json);
    assert.deepEqual(map.get("ACH_STR"), { achieved: 1, unlockTime: 0 });
    assert.deepEqual(map.get("ACH_OBJ"), { achieved: 1, unlockTime: 123 });
    assert.deepEqual(map.get("ACH_ID"), { achieved: 0, unlockTime: 0 });
    assert.equal(map.size, 3);
  });

  test("JSON inválido ou nulo não lança e retorna mapa vazio", () => {
    assert.equal(parseEmulatorJson("{ quebrado").size, 0);
    assert.equal(parseEmulatorJson("null").size, 0);
    assert.equal(parseEmulatorJson("").size, 0);
  });
});

describe("parseBinaryVDF", () => {
  // Helpers para montar um VDF binário sintético
  const str = (s) => Buffer.concat([Buffer.from(s, "utf8"), Buffer.from([0])]);
  const node = (key, ...children) => Buffer.concat([Buffer.from([0x00]), str(key), ...children, Buffer.from([0x08])]);
  const kvStr = (key, val) => Buffer.concat([Buffer.from([0x01]), str(key), str(val)]);
  const kvInt = (key, val) => {
    const b = Buffer.alloc(4);
    b.writeInt32LE(val);
    return Buffer.concat([Buffer.from([0x02]), str(key), b]);
  };
  const kvU64 = (key, val) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(val);
    return Buffer.concat([Buffer.from([0x07]), str(key), b]);
  };

  test("decodifica objetos aninhados, strings, int32 e uint64", () => {
    const buf = Buffer.concat([
      node(
        "cache",
        kvStr("gamename", "Elden Ring"),
        kvInt("crc", -42),
        node("stats", kvInt("1", 7)),
        kvU64("steamid", 76561197960265729n)
      ),
      Buffer.from([0x08]),
    ]);

    const obj = parseBinaryVDF(buf);
    assert.deepEqual(obj, {
      cache: {
        gamename: "Elden Ring",
        crc: -42,
        stats: { 1: 7 },
        steamid: "76561197960265729",
      },
    });
  });

  test("buffer vazio retorna objeto vazio", () => {
    assert.deepEqual(parseBinaryVDF(Buffer.alloc(0)), {});
  });

  test("tipo desconhecido interrompe o parsing sem lançar", () => {
    const buf = Buffer.concat([kvStr("ok", "1"), Buffer.from([0x7f]), str("lixo")]);
    assert.deepEqual(parseBinaryVDF(buf), { ok: "1" });
  });
});
