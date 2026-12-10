const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const {
  sanitizeCoverName,
  buildSafeCoverUrl,
  parseSteamAppsPlaytime,
  formatDurationText,
  parseHumanDuration,
  resolveImportedDuration,
  matchGameRecord,
  sanitizeEnvValue,
  maskSecretHint,
} = require("../lib/utils");

describe("sanitizeCoverName", () => {
  test("gera slug sem acentos e caracteres especiais", () => {
    assert.equal(sanitizeCoverName("POKKÉN Tournament DX"), "pokken-tournament-dx");
    assert.equal(sanitizeCoverName("Assassin's Creed: Valhalla"), "assassin-s-creed-valhalla");
  });

  test("impede path traversal", () => {
    const slug = sanitizeCoverName("../../Windows/System32");
    assert.ok(!slug.includes("/") && !slug.includes("\\") && !slug.includes(".."));
  });

  test("retorna 'game' para nomes vazios ou só com símbolos", () => {
    assert.equal(sanitizeCoverName(""), "game");
    assert.equal(sanitizeCoverName("!!!"), "game");
    assert.equal(sanitizeCoverName(undefined), "game");
  });
});

describe("buildSafeCoverUrl", () => {
  test("aceita HTTPS de hosts permitidos e preserva path + query", () => {
    assert.equal(
      buildSafeCoverUrl("https://cdn2.steamgriddb.com/grid/abc.png?v=1"),
      "https://cdn2.steamgriddb.com/grid/abc.png?v=1"
    );
  });

  test("descarta credenciais, porta e fragmento da URL reconstruída", () => {
    assert.equal(
      buildSafeCoverUrl("https://user:pass@i.imgur.com/x.jpg#frag"),
      "https://i.imgur.com/x.jpg"
    );
  });

  test("rejeita HTTP, hosts fora da allowlist e subdomínios falsos (SSRF)", () => {
    assert.equal(buildSafeCoverUrl("http://i.imgur.com/x.jpg"), null);
    assert.equal(buildSafeCoverUrl("https://evil.com/x.jpg"), null);
    assert.equal(buildSafeCoverUrl("https://i.imgur.com.evil.com/x.jpg"), null);
    assert.equal(buildSafeCoverUrl("https://127.0.0.1/x.jpg"), null);
    assert.equal(buildSafeCoverUrl("file:///C:/Windows/win.ini"), null);
  });

  test("rejeita entradas inválidas", () => {
    assert.equal(buildSafeCoverUrl(""), null);
    assert.equal(buildSafeCoverUrl(null), null);
    assert.equal(buildSafeCoverUrl(42), null);
    assert.equal(buildSafeCoverUrl("não é url"), null);
  });
});

describe("parseSteamAppsPlaytime", () => {
  const vdf = `
"UserLocalConfigStore"
{
  "Software"
  {
    "Valve"
    {
      "Steam"
      {
        "apps"
        {
          "570"
          {
            "LastPlayed"   "1700000000"
            "Playtime"     "1234"
          }
          "730"
          {
            "Playtime"     "abc"
            "cloud"
            {
              "Playtime"   "9999"
            }
          }
        }
      }
    }
  }
  "apps"
  {
    "notanumber"
    {
      "Playtime" "5"
    }
  }
}`;

  test("extrai playtime e lastPlayed por AppID dentro de 'apps'", () => {
    const map = parseSteamAppsPlaytime(vdf);
    assert.deepEqual(map.get("570"), { playtimeMinutes: 1234, lastPlayedUnix: 1700000000 });
  });

  test("ignora valores inválidos, chaves aninhadas e AppIDs não numéricos", () => {
    const map = parseSteamAppsPlaytime(vdf);
    assert.deepEqual(map.get("730"), { playtimeMinutes: 0, lastPlayedUnix: 0 });
    assert.equal(map.has("notanumber"), false);
    assert.equal(map.size, 2);
  });

  test("suporta CRLF e conteúdo vazio", () => {
    assert.equal(parseSteamAppsPlaytime(vdf.replace(/\n/g, "\r\n")).get("570").playtimeMinutes, 1234);
    assert.equal(parseSteamAppsPlaytime("").size, 0);
  });
});

describe("formatDurationText", () => {
  test("formata segundos, minutos e horas", () => {
    assert.equal(formatDurationText(0), "0m");
    assert.equal(formatDurationText(45), "45s");
    assert.equal(formatDurationText(60), "1m");
    assert.equal(formatDurationText(3600), "1h");
    assert.equal(formatDurationText(3600 * 12 + 60 * 30), "12h 30m");
  });

  test("trata entradas inválidas/negativas como zero", () => {
    assert.equal(formatDurationText(-50), "0m");
    assert.equal(formatDurationText("abc"), "0m");
    assert.equal(formatDurationText(undefined), "0m");
  });
});

describe("parseHumanDuration", () => {
  test("aceita números e strings numéricas como segundos", () => {
    assert.equal(parseHumanDuration(90), 90);
    assert.equal(parseHumanDuration("12:30h"), 45000);
    assert.equal(parseHumanDuration("03:05"), 11100);
    assert.equal(parseHumanDuration("12:75h"), null);
    assert.equal(parseHumanDuration(12.6), 13);
    assert.equal(parseHumanDuration("300"), 300);
    assert.equal(parseHumanDuration(-5), 0);
  });

  test("interpreta formatos humanos h/m/s (inclusive decimais com vírgula)", () => {
    assert.equal(parseHumanDuration("2h 30m"), 9000);
    assert.equal(parseHumanDuration("1h"), 3600);
    assert.equal(parseHumanDuration("45s"), 45);
    assert.equal(parseHumanDuration("1,5h"), 5400);
    assert.equal(parseHumanDuration("10M 5S"), 605);
  });

  test("retorna null para entradas não reconhecidas", () => {
    assert.equal(parseHumanDuration(""), null);
    assert.equal(parseHumanDuration("abc"), null);
    assert.equal(parseHumanDuration(null), null);
    assert.equal(parseHumanDuration({}), null);
    assert.equal(parseHumanDuration(NaN), null);
  });

  test("é round-trip com formatDurationText", () => {
    for (const sec of [0, 45, 60, 3600, 5400, 45000]) {
      assert.equal(parseHumanDuration(formatDurationText(sec)), sec);
    }
  });
});

describe("resolveImportedDuration", () => {
  test("usa o valor bruto quando o formatado é coerente", () => {
    assert.equal(resolveImportedDuration(3600, "1h"), 3600);
  });

  test("usa o formatado quando o bruto está ausente/inválido", () => {
    assert.equal(resolveImportedDuration(undefined, "2h"), 7200);
    assert.equal(resolveImportedDuration("lixo", "30m"), 1800);
  });

  test("prioriza edição manual do campo *Formatted quando o bruto não mudou", () => {
    // Bruto ainda igual ao salvo (3600) mas usuário editou o formatado para 5h
    assert.equal(resolveImportedDuration(3600, "5h", 3600), 18000);
    // Bruto difere do salvo -> usuário editou o bruto, ele prevalece
    assert.equal(resolveImportedDuration(7200, "5h", 3600), 7200);
  });

  test("retorna null quando nada é interpretável", () => {
    assert.equal(resolveImportedDuration(undefined, undefined), null);
  });
});

describe("matchGameRecord", () => {
  const db = [
    { id: 1, name: "Elden Ring", custom_name: null, path: "C:\\Games\\Elden Ring.lnk", steam_id: "1245620", resolved_exe: "eldenring.exe" },
    { id: 2, name: "hollow knight", custom_name: "Hollow Knight", path: "C:\\Games\\HK.lnk", steam_id: null, resolved_exe: "hollow_knight.exe" },
    { id: 3, name: "Game A", path: "C:\\a.lnk", resolved_exe: "launcher.exe" },
    { id: 4, name: "Game B", path: "C:\\b.lnk", resolved_exe: "launcher.exe" },
  ];

  test("casa por caminho (case-insensitive) com prioridade máxima", () => {
    assert.equal(matchGameRecord({ path: "c:\\games\\hk.lnk", steamId: "1245620" }, db).id, 2);
  });

  test("casa por Steam AppID, nome original e nome customizado", () => {
    assert.equal(matchGameRecord({ steam_id: 1245620 }, db).id, 1);
    assert.equal(matchGameRecord({ originalName: "ELDEN RING" }, db).id, 1);
    assert.equal(matchGameRecord({ customName: "hollow knight" }, db).id, 2);
  });

  test("casa por executável somente quando é único", () => {
    assert.equal(matchGameRecord({ resolvedExe: "HOLLOW_KNIGHT.EXE" }, db).id, 2);
    assert.equal(matchGameRecord({ resolvedExe: "launcher.exe" }, db), null);
  });

  test("retorna null quando não encontra", () => {
    assert.equal(matchGameRecord({ name: "Inexistente" }, db), null);
    assert.equal(matchGameRecord({}, db), null);
  });
});

describe("sanitizeEnvValue", () => {
  test("remove quebras de linha (impede injeção de variáveis no .env)", () => {
    assert.equal(sanitizeEnvValue("abc\nAPI_TOKEN=hack"), "abcAPI_TOKEN=hack");
    assert.equal(sanitizeEnvValue("  valor\r\n "), "valor");
    assert.equal(sanitizeEnvValue(null), "");
    assert.equal(sanitizeEnvValue(3060), "3060");
  });
});

describe("maskSecretHint", () => {
  test("mostra apenas os 4 últimos caracteres", () => {
    assert.equal(maskSecretHint("gl_sec_123456789"), "••••••••6789");
  });

  test("mascara totalmente segredos curtos e retorna vazio sem segredo", () => {
    assert.equal(maskSecretHint("abcd"), "••••••••");
    assert.equal(maskSecretHint(""), "");
    assert.equal(maskSecretHint(undefined), "");
  });
});
