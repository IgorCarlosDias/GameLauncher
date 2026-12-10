import { test } from "node:test";
import assert from "node:assert/strict";
import { hasTlsPin, normalizeTlsPort, normalizeTlsSpki, tlsPinTargets } from "./tlsPin.js";

const SPKI = "a".repeat(64);

test("aceita só impressão digital SHA-256 em hexadecimal", () => {
  assert.equal(normalizeTlsSpki(SPKI.toUpperCase()), SPKI);
  assert.equal(normalizeTlsSpki("abc"), "");
  assert.equal(normalizeTlsSpki("g".repeat(64)), "");
  assert.equal(normalizeTlsSpki(null), "");
});

test("porta HTTPS precisa ser válida", () => {
  assert.equal(normalizeTlsPort(3062), "3062");
  assert.equal(normalizeTlsPort("3062"), "3062");
  assert.equal(normalizeTlsPort(0), "");
  assert.equal(normalizeTlsPort(70000), "");
  assert.equal(normalizeTlsPort("x"), "");
});

test("pin vale para o IP da rede local e do Tailscale, sem repetir", () => {
  assert.equal(hasTlsPin({ tlsPort: "3062" }), false);
  assert.deepEqual(tlsPinTargets({ tlsPort: "3062", tlsSpki: SPKI, lanIp: "192.168.0.10", tailscaleIp: "100.64.1.2" }), [
    { host: "192.168.0.10", port: 3062, sha256: SPKI },
    { host: "100.64.1.2", port: 3062, sha256: SPKI },
  ]);
  assert.deepEqual(tlsPinTargets({ tlsPort: 3062, tlsSpki: SPKI, lanIp: "192.168.0.10", tailscaleIp: "192.168.0.10" }), [
    { host: "192.168.0.10", port: 3062, sha256: SPKI },
  ]);
});
