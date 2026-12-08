const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const {
  isTailscaleIp,
  isValidWolBroadcastIp,
  isAllowedSupabaseUrl,
  getAllowedSubnetPrefix,
  getSelectiveBindAddresses,
  isAllowedClientIp,
  isAllowedOrigin,
  verifyTokenTimingSafe,
  extractRequestToken,
} = require("../lib/security");
const { buildDiscoveryPayload } = require("../services/discoveryService");

const MOCK_NETS = {
  Ethernet: [{ family: "IPv4", internal: false, address: "10.0.0.5", netmask: "255.255.255.0" }],
  Tailscale: [{ family: "IPv4", internal: false, address: "100.80.1.5", netmask: "255.192.0.0" }],
};

describe("getAllowedSubnetPrefix & getSelectiveBindAddresses", () => {
  test("deriva o prefixo /24 do SERVER_IP e retorna vazio para loopback/inválido", () => {
    assert.equal(getAllowedSubnetPrefix("10.0.5.20"), "10.0.5.");
    assert.equal(getAllowedSubnetPrefix(" 192.168.1.50 "), "192.168.1.");
    assert.equal(getAllowedSubnetPrefix("127.0.0.1"), "");
    assert.equal(getAllowedSubnetPrefix("not-an-ip"), "");
    assert.equal(getAllowedSubnetPrefix(undefined), "");
  });

  test("bind seletivo nunca retorna 0.0.0.0", () => {
    const binds = getSelectiveBindAddresses("10.0.0.5", MOCK_NETS);
    assert.ok(binds.includes("127.0.0.1"));
    assert.ok(binds.includes("10.0.0.5"));
    assert.ok(binds.includes("100.80.1.5"));
    assert.ok(!binds.includes("0.0.0.0"));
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
    assert.equal(isAllowedClientIp("127.0.0.1", SERVER, { networkInterfaces: MOCK_NETS }), true);
    assert.equal(isAllowedClientIp("::1", SERVER, { networkInterfaces: MOCK_NETS }), true);
    assert.equal(isAllowedClientIp("::ffff:127.0.0.1", SERVER, { networkInterfaces: MOCK_NETS }), true);
  });

  test("libera IPs da sub-rede real (via netmask) e Tailscale com interface/ACL", () => {
    assert.equal(isAllowedClientIp("10.0.0.99", SERVER, { networkInterfaces: MOCK_NETS }), true);
    assert.equal(isAllowedClientIp("::ffff:10.0.0.99", SERVER, { networkInterfaces: MOCK_NETS }), true);
    assert.equal(isAllowedClientIp("100.100.1.1", SERVER, { networkInterfaces: MOCK_NETS }), true);
    // ACL explícita de Tailscale restringe apenas aos IPs listados
    assert.equal(
      isAllowedClientIp("100.100.1.1", SERVER, {
        networkInterfaces: MOCK_NETS,
        allowedTailscaleIps: "100.100.1.1",
      }),
      true
    );
    assert.equal(
      isAllowedClientIp("100.100.1.2", SERVER, {
        networkInterfaces: MOCK_NETS,
        allowedTailscaleIps: "100.100.1.1",
      }),
      false
    );
  });

  test("bloqueia IPs externos, de outras sub-redes e vazios", () => {
    assert.equal(isAllowedClientIp("8.8.8.8", SERVER, { networkInterfaces: MOCK_NETS }), false);
    assert.equal(isAllowedClientIp("10.0.1.5", SERVER, { networkInterfaces: MOCK_NETS }), false);
    assert.equal(isAllowedClientIp("192.168.0.50", SERVER, { networkInterfaces: MOCK_NETS }), false);
    assert.equal(isAllowedClientIp("", SERVER, { networkInterfaces: MOCK_NETS }), false);
    assert.equal(isAllowedClientIp(null, SERVER, { networkInterfaces: MOCK_NETS }), false);
  });
});

describe("isAllowedOrigin (allowlist exata)", () => {
  const SERVER = "192.168.1.10";
  const OPTS = {
    networkInterfaces: {
      Ethernet: [{ family: "IPv4", internal: false, address: SERVER, netmask: "255.255.255.0" }],
    },
    frontendPort: "8060",
    apiPort: "3060",
    magicDnsHost: "meu-pc.tail1234.ts.net",
  };

  test("rejeita Origin vazio por padrão e aceita somente quando allowEmptyOrigin=true", () => {
    assert.equal(isAllowedOrigin(undefined, SERVER, OPTS), false);
    assert.equal(isAllowedOrigin("", SERVER, OPTS), false);
    assert.equal(isAllowedOrigin("", SERVER, { ...OPTS, allowEmptyOrigin: true }), true);
  });

  test("aceita apenas origens da allowlist exata (Capacitor, localhost, IP do servidor e MagicDNS próprio)", () => {
    assert.equal(isAllowedOrigin("http://localhost", SERVER, OPTS), true);
    assert.equal(isAllowedOrigin("https://localhost", SERVER, OPTS), true);
    assert.equal(isAllowedOrigin("capacitor://localhost", SERVER, OPTS), true);
    assert.equal(isAllowedOrigin("http://192.168.1.10:8060", SERVER, OPTS), true);
    assert.equal(isAllowedOrigin("https://meu-pc.tail1234.ts.net", SERVER, OPTS), true);
  });

  test("rejeita outros IPs da LAN, outros *.ts.net, origens externas e malformadas", () => {
    assert.equal(isAllowedOrigin("http://192.168.1.77:9999", SERVER, OPTS), false);
    assert.equal(isAllowedOrigin("https://outro-pc.tail9999.ts.net", SERVER, OPTS), false);
    assert.equal(isAllowedOrigin("https://evil.com", SERVER, OPTS), false);
    assert.equal(isAllowedOrigin("not a url", SERVER, OPTS), false);
  });
});

describe("verifyTokenTimingSafe (FAIL-CLOSED)", () => {
  test("rejeita sempre que o segredo esperado estiver vazio/ausente", () => {
    assert.equal(verifyTokenTimingSafe("qualquer", ""), false);
    assert.equal(verifyTokenTimingSafe("", ""), false);
    assert.equal(verifyTokenTimingSafe("qualquer", undefined), false);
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

describe("extractRequestToken (sem query string ?token=)", () => {
  test("prioriza Authorization: Bearer e aceita x-api-token", () => {
    const req = { headers: { authorization: "bearer   tok1 ", "x-api-token": "tok2" }, query: { token: "tok3" } };
    assert.equal(extractRequestToken(req), "tok1");
    assert.equal(extractRequestToken({ headers: { "x-api-token": " tok2 " }, query: { token: "tok3" } }), "tok2");
  });

  test("nunca extrai token da query string ?token=", () => {
    assert.equal(extractRequestToken({ headers: {}, query: { token: "tok3" } }), "");
  });
});

describe("Validações auxiliares e /discover público", () => {
  test("buildDiscoveryPayload nunca inclui localToken", () => {
    const payload = buildDiscoveryPayload({ port: 3060, version: "1.30.0", requiresAuth: true });
    assert.equal("localToken" in payload, false);
    assert.equal(payload.service, "gamelauncher");
    assert.equal(payload.requiresAuth, true);
  });

  test("valida broadcastIp privado/broadcast e URLs Supabase HTTPS", () => {
    assert.equal(isValidWolBroadcastIp("192.168.0.255"), true);
    assert.equal(isValidWolBroadcastIp("255.255.255.255"), true);
    assert.equal(isValidWolBroadcastIp("8.8.8.8"), false);
    assert.equal(isAllowedSupabaseUrl("https://abc.supabase.co"), true);
    assert.equal(isAllowedSupabaseUrl("http://evil.com"), false);
  });
});
