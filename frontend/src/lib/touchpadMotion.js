/**
 * Corretor adaptativo de linha reta (Angle Snapping) para o Touchpad Virtual.
 *
 * - Suaviza o vetor de direção para filtrar micro-tremores do toque capacitivo.
 * - Atenua desvios involuntários próximos da horizontal ou vertical (como o arco
 *   natural do polegar ao deslizar para a direita) de forma progressiva.
 * - Mantém precisão 1:1 livre em movimentos lentos e curtos (clicar em botões pequenos)
 *   e libera imediatamente em diagonais intencionais ou curvas/inversões bruscas.
 */

const DEG_TO_RAD = Math.PI / 180;

export const ANGLE_SNAP_DEFAULTS = {
  fullSnapRad: 14 * DEG_TO_RAD, // Até ±14° da horizontal/vertical: linha reta plena
  releaseRad: 24 * DEG_TO_RAD,  // Entre 14° e 24°: transição suave para movimento livre
  minVelocity: 0.025,           // px/ms (25 px/s): abaixo disso mantém controle 1:1 livre
  fullVelocity: 0.1,            // px/ms (100 px/s): a partir daqui estabilização plena
  minTravel: 3.5,               // px iniciais livres para ler a intenção real do gesto
  fullTravel: 12,               // px acumulados para atingir estabilização plena
  pauseResetMs: 140,            // Pausa longa com o dedo parado reinicia a direção
  dtMinMs: 4,
  dtMaxMs: 48,
  defaultDtMs: 16,
};

function smoothstep(edge0, edge1, x) {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function createAngleSnapState() {
  return {
    dirX: 0,
    dirY: 0,
    avgVelocity: 0,
    gestureTravel: 0,
    lastTime: 0,
    initialized: false,
    lockedAxis: null, // null | "x" | "y"
    lockStrength: 0,  // 0..1
  };
}

export function resetAngleSnapState(state, now = 0) {
  state.dirX = 0;
  state.dirY = 0;
  state.avgVelocity = 0;
  state.gestureTravel = 0;
  state.lastTime = now;
  state.initialized = false;
  state.lockedAxis = null;
  state.lockStrength = 0;
}

/**
 * Aplica o corretor adaptativo de linha reta a um delta bruto (rawDx, rawDy).
 * @param {ReturnType<typeof createAngleSnapState>} state
 * @param {number} rawDx
 * @param {number} rawDy
 * @param {number} now Timestamp em ms (ex.: performance.now())
 * @param {{ enabled?: boolean, config?: typeof ANGLE_SNAP_DEFAULTS }} [options]
 * @returns {{ dx: number, dy: number, lockedAxis: "x" | "y" | null, lockStrength: number }}
 */
export function applyAdaptiveAngleSnap(
  state,
  rawDx,
  rawDy,
  now,
  { enabled = true, config = ANGLE_SNAP_DEFAULTS } = {}
) {
  if (!enabled || (rawDx === 0 && rawDy === 0)) {
    state.lockedAxis = null;
    state.lockStrength = 0;
    return { dx: rawDx, dy: rawDy, lockedAxis: null, lockStrength: 0 };
  }

  const stepDist = Math.hypot(rawDx, rawDy);
  const rawDt =
    state.lastTime > 0 && now > state.lastTime ? now - state.lastTime : config.defaultDtMs;
  const dt = Math.max(config.dtMinMs, Math.min(config.dtMaxMs, rawDt));
  state.lastTime = now;

  if (rawDt > config.pauseResetMs && state.initialized) {
    // Dedo ficou parado por tempo suficiente para iniciar um novo vetor direcional
    state.dirX = rawDx;
    state.dirY = rawDy;
    state.avgVelocity = stepDist / dt;
    state.gestureTravel = stepDist;
    state.lockStrength *= 0.2;
  } else if (!state.initialized) {
    state.dirX = rawDx;
    state.dirY = rawDy;
    state.avgVelocity = stepDist / dt;
    state.gestureTravel = stepDist;
    state.initialized = true;
  } else {
    state.gestureTravel += stepDist;
    const instantVel = stepDist / dt;
    state.avgVelocity = state.avgVelocity * 0.65 + instantVel * 0.35;

    const dirMag = Math.hypot(state.dirX, state.dirY);
    const cosAngle =
      dirMag > 1e-6 ? (rawDx * state.dirX + rawDy * state.dirY) / (stepDist * dirMag) : 1;

    if (cosAngle < 0) {
      // Inversão brusca (> 90°): responde imediatamente sem arrastar a direção anterior
      state.dirX = rawDx;
      state.dirY = rawDy;
      state.lockStrength *= 0.25;
    } else if (cosAngle < 0.35) {
      // Curva fechada (~70°–90°, ex.: movimento em "L"): adapta rapidamente ao novo eixo
      state.dirX = state.dirX * 0.25 + rawDx * 0.75;
      state.dirY = state.dirY * 0.25 + rawDy * 0.75;
    } else {
      const alpha = Math.min(0.55, Math.max(0.24, stepDist / 14));
      state.dirX = state.dirX * (1 - alpha) + rawDx * alpha;
      state.dirY = state.dirY * (1 - alpha) + rawDy * alpha;
    }
  }

  const absDirX = Math.abs(state.dirX);
  const absDirY = Math.abs(state.dirY);
  if (absDirX < 1e-6 && absDirY < 1e-6) {
    state.lockedAxis = null;
    state.lockStrength = 0;
    return { dx: rawDx, dy: rawDy, lockedAxis: null, lockStrength: 0 };
  }

  const angleFromH = Math.atan2(absDirY, absDirX);
  const angleFromV = Math.atan2(absDirX, absDirY);

  let candidateAxis = "x";
  let deviationRad = angleFromH;
  if (angleFromV < angleFromH) {
    candidateAxis = "y";
    deviationRad = angleFromV;
  }

  const angleWeight = 1 - smoothstep(config.fullSnapRad, config.releaseRad, deviationRad);
  const velWeight = smoothstep(config.minVelocity, config.fullVelocity, state.avgVelocity);
  const travelWeight = smoothstep(config.minTravel, config.fullTravel, state.gestureTravel);
  const targetStrength = angleWeight * velWeight * travelWeight;

  // Engata com agilidade (travelWeight já suaviza o início) e solta rapidamente ao sair do cone
  if (targetStrength < state.lockStrength) {
    state.lockStrength = state.lockStrength * 0.3 + targetStrength * 0.7;
  } else {
    state.lockStrength = state.lockStrength * 0.2 + targetStrength * 0.8;
  }

  if (state.lockStrength < 0.02) {
    state.lockedAxis = null;
    state.lockStrength = 0;
    return { dx: rawDx, dy: rawDy, lockedAxis: null, lockStrength: 0 };
  }

  const effectiveStrength =
    angleWeight >= 0.99 && state.lockStrength >= 0.9 ? 1 : state.lockStrength;

  state.lockedAxis = candidateAxis;

  if (candidateAxis === "x") {
    return {
      dx: rawDx,
      dy: rawDy * (1 - effectiveStrength),
      lockedAxis: "x",
      lockStrength: effectiveStrength,
    };
  }

  return {
    dx: rawDx * (1 - effectiveStrength),
    dy: rawDy,
    lockedAxis: "y",
    lockStrength: effectiveStrength,
  };
}
