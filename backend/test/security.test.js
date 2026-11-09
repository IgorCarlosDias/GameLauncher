const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const {
  isTailscaleIp,
  getAllowedSubnetPrefix,
  isAllowedClientIp,
  isAllowedOrigin,
  verifyTokenTimingSafe,
  extractRequestToken,
} = require("../lib/security");

describe("getAllowedSubnetPrefix", () => {
  test("deriva o prefixo /24 do SERVER_IP", () => {
    assert.equal(getAllowedSubnetPrefix("10.0.5.20"), "10.0.5.");
    assert.equal(getAllowedSubnetPrefix(" 192.168.1.50 "), "192.168.1.");
  });

  test("usa fallback 192.168.0. para loopback, vazio ou IP inválido", () => {
    assert.equal(getAllowedSubnetPrefix("127.0.0.1"), "192.168.0.");
    assert.equal(getAllowedSubnetPrefix("not-an-ip"), "192.168.0.");
    assert.equal(getAllowedSubnetPrefix(undefined), "192.168.0.");
  });
});

describe("isTailscaleIp", () => {
  test("aceita somente a faixa CGNAT 100.64.0.0/10", () => {
    assert.equal(isTailscaleIp("100.64.0.1"), true);
    assert.equal(isTailscaleIp("100.127.255.254"), true);
    assert.equal(isTailscaleIp("100.63.0.1"), false);
    assert.equal(isTailscaleIp("100.128.0.1"), false);
    assert.equal(isTailscaleIp("8.8.8.8"), false);
  });
});

describe("isAllowedClientIp", () => {
  const SERVER = "10.0.0.5";

  test("libera loopback (inclusive IPv4 mapeado em IPv6)", () => {
    assert.equal(isAllowedClientIp("127.0.0.1", SERVER), true);
    assert.equal(isAllowedClientIp("::1", SERVER), true);
    assert.equal(isAllowedClientIp("::ffff:127.0.0.1", SERVER), true);
  });

  test("libera IPs da sub-rede do servidor e Tailscale", () => {
    assert.equal(isAllowedClientIp("10.0.0.99", SERVER), true);
    assert.equal(isAllowedClientIp("::ffff:10.0.0.99", SERVER), true);
    assert.equal(isAllowedClientIp("100.100.1.1", SERVER), true);
  });

  test("bloqueia IPs externos, de outras sub-redes e vazios", () => {
    assert.equal(isAllowedClientIp("8.8.8.8", SERVER), false);
    assert.equal(isAllowedClientIp("10.0.1.5", SERVER), false);
    assert.equal(isAllowedClientIp("", SERVER), false);
    assert.equal(isAllowedClientIp(null, SERVER), false);
  });

  test("não confunde sub-redes com prefixo numérico parecido", () => {
    assert.equal(isAllowedClientIp("11.0.0.5", SERVER), false);
    assert.equal(isAllowedClientIp("110.0.0.5", SERVER), false);
  });
});

describe("isAllowedOrigin", () => {
  const SERVER = "192.168.1.10";

  test("aceita requisições sem Origin", () => {
    assert.equal(isAllowedOrigin(undefined, SERVER), true);
    assert.equal(isAllowedOrigin("", SERVER), true);
  });

  test("aceita localhost (incluindo origens WebView Capacitor Android), IP do servidor, sub-rede e Tailscale", () => {
    assert.equal(isAllowedOrigin("http://localhost:5173", SERVER), true);
    assert.equal(isAllowedOrigin("http://localhost", SERVER), true);
    assert.equal(isAllowedOrigin("https://localhost", SERVER), true);
    assert.equal(isAllowedOrigin("capacitor://localhost", SERVER), true);
    assert.equal(isAllowedOrigin("http://192.168.1.10:8060", SERVER), true);
    assert.equal(isAllowedOrigin("http://192.168.1.77:9999", SERVER), true);
    assert.equal(isAllowedOrigin("http://100.80.1.2:8060", SERVER), true);
    assert.equal(isAllowedOrigin("https://meu-pc.tail1234.ts.net", SERVER), true);
  });

  test("rejeita origens externas e malformadas", () => {
    assert.equal(isAllowedOrigin("https://evil.com", SERVER), false);
    assert.equal(isAllowedOrigin("http://10.0.0.1:8060", SERVER), false);
    assert.equal(isAllowedOrigin("not a url", SERVER), false);
  });
});

describe("verifyTokenTimingSafe", () => {
  test("sem token esperado configurado, libera", () => {
    assert.equal(verifyTokenTimingSafe("qualquer", ""), true);
  });

  test("compara tokens ignorando espaços nas bordas", () => {
    assert.equal(verifyTokenTimingSafe("gl_sec_abc", "gl_sec_abc"), true);
    assert.equal(verifyTokenTimingSafe("  gl_sec_abc  ", "gl_sec_abc"), true);
  });

  test("rejeita tokens diferentes, de tamanho diferente, vazios ou não-string", () => {
    assert.equal(verifyTokenTimingSafe("gl_sec_abd", "gl_sec_abc"), false);
    assert.equal(verifyTokenTimingSafe("gl_sec_ab", "gl_sec_abc"), false);
    assert.equal(verifyTokenTimingSafe("", "gl_sec_abc"), false);
    assert.equal(verifyTokenTimingSafe(undefined, "gl_sec_abc"), false);
    assert.equal(verifyTokenTimingSafe(12345, "12345"), false);
  });
});

describe("extractRequestToken", () => {
  test("prioriza Authorization: Bearer (case-insensitive)", () => {
    const req = { headers: { authorization: "bearer   tok1 ", "x-api-token": "tok2" }, query: { token: "tok3" } };
    assert.equal(extractRequestToken(req), "tok1");
  });

  test("cai para x-api-token e depois query ?token=", () => {
    assert.equal(extractRequestToken({ headers: { "x-api-token": " tok2 " }, query: { token: "tok3" } }), "tok2");
    assert.equal(extractRequestToken({ headers: {}, query: { token: "tok3" } }), "tok3");
  });

  test("ignora Authorization sem esquema Bearer e retorna vazio sem token", () => {
    assert.equal(extractRequestToken({ headers: { authorization: "Basic abc" } }), "");
    assert.equal(extractRequestToken({ headers: {} }), "");
    assert.equal(extractRequestToken({}), "");
  });
});
