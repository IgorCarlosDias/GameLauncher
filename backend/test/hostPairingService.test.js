const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  formatPairingCode,
  loadHostIdentity,
  saveHostIdentity,
  createHostPairingManager,
} = require("../services/hostPairingService");

test("formatPairingCode formata códigos de 6 dígitos com hífen", () => {
  assert.equal(formatPairingCode("482917"), "482-917");
  assert.equal(formatPairingCode("482-917"), "482-917");
  assert.equal(formatPairingCode("123"), "123");
});

test("loadHostIdentity cria e persiste localSecret único e unlinkHost limpa hostId", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gl-host-id-"));
  const file = path.join(tmpDir, "host-identity.json");
  try {
    const first = loadHostIdentity(file);
    assert.ok(first.localSecret.length >= 32);
    assert.equal(first.hostId, "");

    saveHostIdentity({ ...first, hostId: "host-123", userId: "user-456" }, file);
    const mgr = createHostPairingManager({ identityFile: file });
    assert.equal(mgr.getStatus().paired, true);
    assert.equal(mgr.getStatus().hostId, "host-123");

    mgr.unlinkHost();
    assert.equal(mgr.getStatus().paired, false);
    assert.equal(mgr.getStatus().hostId, "");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
