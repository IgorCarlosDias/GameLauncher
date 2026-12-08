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

test("separa hostSecret de device_token revogável e rotaciona segredos no unlinkHost", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gl-host-id-"));
  const file = path.join(tmpDir, "host-identity.json");
  try {
    const first = loadHostIdentity(file);
    assert.ok(first.hostSecret.length >= 32);
    assert.equal(first.hostId, "");

    saveHostIdentity({ ...first, hostId: "host-123", userId: "user-456" }, file);
    const mgr = createHostPairingManager({ identityFile: file });
    assert.equal(mgr.getStatus().paired, true);
    assert.equal(mgr.getStatus().hostId, "host-123");

    // hostSecret nunca autentica como device_token de cliente
    assert.equal(mgr.verifyDeviceToken(mgr.getHostSecret()), false);

    // Emite device_token individual e valida + revoga
    const issued = mgr.issueLocalDeviceToken("Pixel Test");
    assert.ok(issued.token.startsWith("gl_dev_"));
    assert.equal(mgr.verifyDeviceToken(issued.token), true);
    assert.equal(mgr.listDevices().length, 1);

    // Verifica que o token puro não está gravado no arquivo em disco (apenas hash)
    const diskRaw = fs.readFileSync(file, "utf8");
    assert.equal(diskRaw.includes(issued.token), false);

    mgr.revokeDevice(issued.id);
    assert.equal(mgr.verifyDeviceToken(issued.token), false);
    assert.equal(mgr.listDevices().length, 0);

    // unlinkHost limpa hostId, revoga dispositivos e rotaciona hostSecret
    const secretBefore = mgr.getHostSecret();
    const second = mgr.issueLocalDeviceToken("Device 2");
    mgr.unlinkHost();
    assert.equal(mgr.getStatus().paired, false);
    assert.equal(mgr.getStatus().hostId, "");
    assert.equal(mgr.verifyDeviceToken(second.token), false);
    assert.notEqual(mgr.getHostSecret(), secretBefore);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
