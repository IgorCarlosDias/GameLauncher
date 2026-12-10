import { test } from "node:test";
import assert from "node:assert/strict";
import {
  accumulateTouchpadDelta,
  getTouchpadSensitivity,
  normalizeTouchpadSensitivity,
  setTouchpadSensitivity,
  subscribeTouchpadSensitivity,
  touchpadGain,
  TOUCHPAD_GAIN_MAX,
  TOUCHPAD_GAIN_MIN,
} from "./touchpadSensitivity.js";

test("ganho cobre 0,25× no mínimo e 6× no máximo, crescendo a cada passo", () => {
  assert.equal(touchpadGain(0), TOUCHPAD_GAIN_MIN);
  assert.equal(touchpadGain(5), TOUCHPAD_GAIN_MAX);
  assert.ok(Math.abs(touchpadGain(2.1) - 2.665) < 1e-9);
  for (let v = 0; v < 5; v = Math.round((v + 0.1) * 10) / 10) {
    assert.ok(touchpadGain(v + 0.1) > touchpadGain(v), `ganho não cresce em ${v}`);
  }
  assert.equal(touchpadGain(99), TOUCHPAD_GAIN_MAX);
  assert.equal(touchpadGain("abc"), touchpadGain(2.1));
});

test("maior sensibilidade percorre mais distância para o mesmo arrasto", () => {
  const travel = (value) => {
    const accum = { x: 0, y: 0 };
    let total = 0;
    for (let i = 0; i < 50; i++) {
      const { sendX } = accumulateTouchpadDelta(accum, 2, 0, touchpadGain(value));
      accum.x -= sendX;
      total += sendX;
    }
    return total;
  };
  assert.equal(travel(0), 25); // 100 px de dedo × 0,25
  assert.equal(travel(5), 600); // 100 px de dedo × 6
  assert.ok(travel(3) > travel(2));
});

test("movimento lento acumula o resto fracionário em vez de travar", () => {
  const accum = { x: 0, y: 0 };
  const gain = touchpadGain(0); // 0,25×
  let sent = 0;
  for (let i = 0; i < 8; i++) {
    const { sendX, sendY } = accumulateTouchpadDelta(accum, 0.5, -0.5, gain);
    accum.x -= sendX;
    accum.y -= sendY;
    sent += sendX;
  }
  assert.equal(sent, 1); // 8 × 0,5 × 0,25 = 1 px, sem perda
  assert.ok(Math.abs(accum.x) < 1e-9);
});

test("store entrega o valor novo na hora e notifica assinantes", () => {
  let calls = 0;
  const off = subscribeTouchpadSensitivity(() => calls++);
  setTouchpadSensitivity(4.26);
  assert.equal(getTouchpadSensitivity(), 4.3);
  setTouchpadSensitivity(4.3);
  assert.equal(calls, 1);
  off();
  setTouchpadSensitivity(0, { fromHost: true });
  assert.equal(getTouchpadSensitivity(), 0);
  assert.equal(normalizeTouchpadSensitivity(""), 2.1);
});
