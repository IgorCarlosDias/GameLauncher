import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PAIRING_GUIDE_SEEN_KEY,
  clampStep,
  hasSeenPairingGuide,
  markPairingGuideSeen,
  resolveSwipe,
  shouldAutoOpenPairingGuide,
} from "./pairingGuide.js";

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    keys: () => [...map.keys()],
  };
}

test("marca o guia como visto só na chave própria", () => {
  const storage = memoryStorage();
  assert.equal(hasSeenPairingGuide(storage), false);
  markPairingGuideSeen(storage);
  assert.equal(hasSeenPairingGuide(storage), true);
  assert.deepEqual(storage.keys(), [PAIRING_GUIDE_SEEN_KEY]);
});

test("armazenamento indisponível não quebra e trata como não visto", () => {
  const broken = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };
  assert.equal(hasSeenPairingGuide(broken), false);
  assert.doesNotThrow(() => markPairingGuideSeen(broken));
  assert.equal(hasSeenPairingGuide(null), false);
});

test("abre sozinho apenas no primeiro acesso sem PC", () => {
  const first = { seen: false, hasSession: true, hostsLoaded: true, linkedHostCount: 0, lanHostCount: 0 };
  assert.equal(shouldAutoOpenPairingGuide(first), true);
  assert.equal(shouldAutoOpenPairingGuide({ ...first, seen: true }), false);
  assert.equal(shouldAutoOpenPairingGuide({ ...first, hasSession: false }), false);
  assert.equal(shouldAutoOpenPairingGuide({ ...first, hostsLoaded: false }), false);
  assert.equal(shouldAutoOpenPairingGuide({ ...first, linkedHostCount: 1 }), false);
  assert.equal(shouldAutoOpenPairingGuide({ ...first, lanHostCount: 1 }), false);
  assert.equal(shouldAutoOpenPairingGuide(), false);
});

test("limita a etapa entre a primeira e a última", () => {
  assert.equal(clampStep(-1), 0);
  assert.equal(clampStep(1), 1);
  assert.equal(clampStep(9), 2);
  assert.equal(clampStep(Number.NaN), 0);
});

test("deslize horizontal troca de etapa; vertical ou curto não", () => {
  assert.equal(resolveSwipe({ dx: -120, dy: 10, width: 400 }), 1);
  assert.equal(resolveSwipe({ dx: 120, dy: 10, width: 400 }), -1);
  assert.equal(resolveSwipe({ dx: -30, dy: 0, width: 400, elapsedMs: 400 }), 0);
  assert.equal(resolveSwipe({ dx: -40, dy: 0, width: 400, elapsedMs: 60 }), 1); // gesto rápido
  assert.equal(resolveSwipe({ dx: -100, dy: 140, width: 400 }), 0); // rolagem vertical
});
