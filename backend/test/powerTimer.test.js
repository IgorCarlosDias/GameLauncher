const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const {
  MIN_SLEEP_TIMER_SEC,
  MAX_SLEEP_TIMER_SEC,
  resolveSleepTimerSeconds,
  createPowerSchedule,
  getActiveScheduleSnapshot,
  formatPowerDurationPt,
} = require("../lib/powerTimer");

describe("resolveSleepTimerSeconds", () => {
  test("aceita delaySeconds, seconds e timerSec válidos", () => {
    assert.deepEqual(resolveSleepTimerSeconds({ delaySeconds: 1800 }), { valid: true, seconds: 1800 });
    assert.deepEqual(resolveSleepTimerSeconds({ seconds: "45" }), { valid: true, seconds: 45 });
    assert.deepEqual(resolveSleepTimerSeconds({ timerSec: 5 }), { valid: true, seconds: 5 });
    assert.deepEqual(resolveSleepTimerSeconds({ delaySeconds: MAX_SLEEP_TIMER_SEC }), {
      valid: true,
      seconds: MAX_SLEEP_TIMER_SEC,
    });
  });

  test("converte delayMinutes / minutes (inclusive decimais com vírgula)", () => {
    assert.deepEqual(resolveSleepTimerSeconds({ delayMinutes: 30 }), { valid: true, seconds: 1800 });
    assert.deepEqual(resolveSleepTimerSeconds({ minutes: "1,5" }), { valid: true, seconds: 90 });
    assert.deepEqual(resolveSleepTimerSeconds({ delayMinutes: 0.5 }), { valid: true, seconds: 30 });
  });

  test("prioriza delaySeconds quando ambos forem informados", () => {
    assert.deepEqual(
      resolveSleepTimerSeconds({ delaySeconds: 120, delayMinutes: 99 }),
      { valid: true, seconds: 120 }
    );
  });

  test("rejeita payloads vazios, não numéricos, abaixo do mínimo ou acima do máximo", () => {
    assert.equal(resolveSleepTimerSeconds({}).valid, false);
    assert.equal(resolveSleepTimerSeconds({ delaySeconds: "" }).valid, false);
    assert.equal(resolveSleepTimerSeconds({ delaySeconds: "abc" }).valid, false);
    assert.equal(resolveSleepTimerSeconds({ delaySeconds: 0 }).valid, false);
    assert.equal(resolveSleepTimerSeconds({ delaySeconds: -10 }).valid, false);
    assert.equal(resolveSleepTimerSeconds({ delaySeconds: MIN_SLEEP_TIMER_SEC - 1 }).valid, false);
    assert.equal(resolveSleepTimerSeconds({ delaySeconds: MAX_SLEEP_TIMER_SEC + 1 }).valid, false);
    assert.equal(resolveSleepTimerSeconds({ delayMinutes: Infinity }).valid, false);
    assert.equal(resolveSleepTimerSeconds({ delaySeconds: {} }).valid, false);
  });
});

describe("createPowerSchedule & getActiveScheduleSnapshot", () => {
  test("cria programação com targetAt exato e calcula remainingSec corretamente", () => {
    const start = 1_700_000_000_000;
    const schedule = createPowerSchedule({ action: "sleep_timer", delaySec: 900, now: start });

    assert.equal(schedule.active, true);
    assert.equal(schedule.action, "sleep_timer");
    assert.equal(schedule.delaySec, 900);
    assert.equal(schedule.scheduledAt, start);
    assert.equal(schedule.targetAt, start + 900_000);

    const mid = getActiveScheduleSnapshot(schedule, start + 300_200);
    assert.equal(mid.remainingSec, 600);
    assert.equal(mid.action, "sleep_timer");

    assert.equal(getActiveScheduleSnapshot(schedule, start + 900_000), null);
    assert.equal(getActiveScheduleSnapshot(schedule, start + 905_000), null);
    assert.equal(getActiveScheduleSnapshot(null, start), null);
  });
});

describe("formatPowerDurationPt", () => {
  test("formata segundos, minutos e horas de forma legível", () => {
    assert.equal(formatPowerDurationPt(45), "45s");
    assert.equal(formatPowerDurationPt(60), "1 min");
    assert.equal(formatPowerDurationPt(90), "1 min 30s");
    assert.equal(formatPowerDurationPt(1800), "30 min");
    assert.equal(formatPowerDurationPt(3600), "1h");
    assert.equal(formatPowerDurationPt(5400), "1h 30 min");
    assert.equal(formatPowerDurationPt(3605), "1h 5s");
  });
});
