import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildModelName,
  DEVICE_NAME_FALLBACK,
  DEVICE_NAME_MAX,
  modelFromUserAgent,
  pickDeviceName,
  sanitizeDeviceName,
} from "./deviceIdentity.js";

test("usa o nome personalizado do Android quando existe", () => {
  assert.equal(
    pickDeviceName({ name: "Galaxy S23 do Igor", manufacturer: "samsung", model: "SM-S918B" }, ""),
    "Galaxy S23 do Igor"
  );
});

test("nome genérico ou bloqueado cai para fabricante + modelo", () => {
  assert.equal(pickDeviceName({ name: "android", manufacturer: "samsung", model: "SM-S918B" }, ""), "Samsung SM-S918B");
  assert.equal(pickDeviceName({ name: "", manufacturer: "Google", model: "Pixel 8" }, ""), "Google Pixel 8");
  assert.equal(buildModelName("motorola", "motorola edge 40"), "motorola edge 40");
});

test("sem plugin usa o modelo do user-agent e, por fim, o padrão", () => {
  const ua = "Mozilla/5.0 (Linux; Android 14; SM-A546E Build/UP1A.231005.007; wv) AppleWebKit/537.36";
  assert.equal(modelFromUserAgent(ua), "SM-A546E");
  assert.equal(pickDeviceName(null, ua), "SM-A546E");
  // Chrome com user-agent reduzido informa só "K"
  assert.equal(pickDeviceName(null, "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit"), DEVICE_NAME_FALLBACK);
  assert.equal(pickDeviceName(undefined, undefined), DEVICE_NAME_FALLBACK);
});

test("sanitiza controle, tags e tamanho", () => {
  assert.equal(sanitizeDeviceName("  Meu\u0000  <b>Celular</b>\n "), "Meu bCelular/b");
  assert.equal(sanitizeDeviceName("x".repeat(200)).length, DEVICE_NAME_MAX);
  assert.equal(Array.from(sanitizeDeviceName("📱".repeat(100))).length, DEVICE_NAME_MAX);
  assert.equal(sanitizeDeviceName(null), "");
});
