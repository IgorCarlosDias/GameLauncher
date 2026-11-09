const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeMacAddress,
  isPrivateLanIpv4,
  computeSubnetBroadcast,
  createMagicPacket,
  detectWakeOnLanTarget,
} = require("../lib/wol");

describe("normalizeMacAddress", () => {
  test("normaliza formatos válidos com dois-pontos, hífen ou sem separador", () => {
    assert.equal(normalizeMacAddress("d8:bb:c1:0a:1b:2c"), "D8:BB:C1:0A:1B:2C");
    assert.equal(normalizeMacAddress("d8-bb-c1-0a-1b-2c"), "D8:BB:C1:0A:1B:2C");
    assert.equal(normalizeMacAddress("  D8BBC10A1B2C "), "D8:BB:C1:0A:1B:2C");
  });

  test("rejeita MAC zerado, broadcast, incompleto ou inválido", () => {
    assert.equal(normalizeMacAddress("00:00:00:00:00:00"), "");
    assert.equal(normalizeMacAddress("FF:FF:FF:FF:FF:FF"), "");
    assert.equal(normalizeMacAddress("D8:BB:C1"), "");
    assert.equal(normalizeMacAddress(""), "");
    assert.equal(normalizeMacAddress(null), "");
  });
});

describe("isPrivateLanIpv4 & computeSubnetBroadcast", () => {
  test("identifica apenas IPs LAN RFC 1918 (exclui Tailscale e públicos)", () => {
    assert.equal(isPrivateLanIpv4("192.168.0.204"), true);
    assert.equal(isPrivateLanIpv4("10.0.0.15"), true);
    assert.equal(isPrivateLanIpv4("172.16.5.2"), true);
    assert.equal(isPrivateLanIpv4("100.80.1.2"), false);
    assert.equal(isPrivateLanIpv4("8.8.8.8"), false);
  });

  test("calcula broadcast direcionado para /24, /23 e /16", () => {
    assert.equal(computeSubnetBroadcast("192.168.0.204", "255.255.255.0"), "192.168.0.255");
    assert.equal(computeSubnetBroadcast("192.168.2.45", "255.255.254.0"), "192.168.3.255");
    assert.equal(computeSubnetBroadcast("10.5.12.9", "255.255.0.0"), "10.5.255.255");
    assert.equal(computeSubnetBroadcast("invalido", "255.255.255.0"), "255.255.255.255");
  });
});

describe("createMagicPacket", () => {
  test("gera exatamente 102 bytes com 6x 0xFF e 16 repetições do MAC", () => {
    const pkt = createMagicPacket("D8:BB:C1:11:22:33");
    assert.equal(pkt.length, 102);
    for (let i = 0; i < 6; i++) {
      assert.equal(pkt[i], 0xff);
    }
    const expectedMac = Buffer.from([0xd8, 0xbb, 0xc1, 0x11, 0x22, 0x33]);
    for (let rep = 0; rep < 16; rep++) {
      const slice = pkt.subarray(6 + rep * 6, 12 + rep * 6);
      assert.deepEqual(slice, expectedMac);
    }
  });

  test("lança erro para MAC inválido", () => {
    assert.throws(() => createMagicPacket("invalido"), /MAC inválido/);
  });
});

describe("detectWakeOnLanTarget", () => {
  const mockNics = {
    "vEthernet (WSL)": [
      { family: "IPv4", internal: false, address: "172.24.16.1", netmask: "255.255.240.0", mac: "00:15:5d:aa:bb:cc" },
    ],
    Tailscale: [
      { family: "IPv4", internal: false, address: "100.90.10.5", netmask: "255.255.255.255", mac: "00:00:00:00:00:00" },
    ],
    "Wi-Fi": [
      { family: "IPv4", internal: false, address: "192.168.0.155", netmask: "255.255.255.0", mac: "a4:c3:f0:11:22:33" },
    ],
    Ethernet: [
      { family: "IPv4", internal: false, address: "192.168.0.204", netmask: "255.255.255.0", mac: "d8:bb:c1:44:55:66" },
    ],
  };

  test("ignora vEthernet/Tailscale e prioriza a placa física correspondente ao SERVER_IP", () => {
    const res = detectWakeOnLanTarget({
      networkInterfaces: mockNics,
      serverIp: "192.168.0.204",
    });
    assert.equal(res.mac, "D8:BB:C1:44:55:66");
    assert.equal(res.broadcastIp, "192.168.0.255");
    assert.equal(res.lanIp, "192.168.0.204");
    assert.equal(res.interfaceName, "Ethernet");
  });

  test("respeita TARGET_MAC explícito do .env", () => {
    const res = detectWakeOnLanTarget({
      networkInterfaces: mockNics,
      serverIp: "192.168.0.204",
      envMac: "a4-c3-f0-11-22-33",
    });
    assert.equal(res.mac, "A4:C3:F0:11:22:33");
    assert.equal(res.source, "env");
  });
});
