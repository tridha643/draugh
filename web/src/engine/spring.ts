export interface SpringConfig {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
}

export interface SpringState {
  readonly position: number;
  readonly velocity: number;
}

export const SPRINGS = {
  snappy: { stiffness: 520, damping: 38, mass: 1 },
  settle: { stiffness: 320, damping: 2 * Math.sqrt(320), mass: 1 },
} as const satisfies Record<string, SpringConfig>;

const CRITICAL_EPSILON = 1e-6;

export function stepSpring(state: SpringState, target: number, config: SpringConfig, dtMs: number): SpringState {
  const t = dtMs / 1000;
  const x0 = state.position - target;
  const v0 = state.velocity;
  const w0 = Math.sqrt(config.stiffness / config.mass);
  const zeta = config.damping / (2 * Math.sqrt(config.stiffness * config.mass));
  const [x, v] = oscillate(x0, v0, w0, zeta, t);
  return { position: target + x, velocity: v };
}

function oscillate(x0: number, v0: number, w0: number, zeta: number, t: number): readonly [number, number] {
  if (Math.abs(zeta - 1) < CRITICAL_EPSILON) return critical(x0, v0, w0, t);
  if (zeta < 1) return underdamped(x0, v0, w0, zeta, t);
  return overdamped(x0, v0, w0, zeta, t);
}

function underdamped(x0: number, v0: number, w0: number, zeta: number, t: number): readonly [number, number] {
  const wd = w0 * Math.sqrt(1 - zeta * zeta);
  const decay = Math.exp(-zeta * w0 * t);
  const b = (v0 + zeta * w0 * x0) / wd;
  const cos = Math.cos(wd * t);
  const sin = Math.sin(wd * t);
  return [decay * (x0 * cos + b * sin), decay * (v0 * cos - (x0 * wd + zeta * w0 * b) * sin)];
}

function critical(x0: number, v0: number, w0: number, t: number): readonly [number, number] {
  const decay = Math.exp(-w0 * t);
  const c = v0 + w0 * x0;
  return [(x0 + c * t) * decay, (v0 - w0 * c * t) * decay];
}

function overdamped(x0: number, v0: number, w0: number, zeta: number, t: number): readonly [number, number] {
  const root = Math.sqrt(zeta * zeta - 1);
  const r1 = -w0 * (zeta - root);
  const r2 = -w0 * (zeta + root);
  const c2 = (v0 - r1 * x0) / (r2 - r1);
  const c1 = x0 - c2;
  const e1 = Math.exp(r1 * t);
  const e2 = Math.exp(r2 * t);
  return [c1 * e1 + c2 * e2, r1 * c1 * e1 + r2 * c2 * e2];
}

export function isSettled(state: SpringState, target: number): boolean {
  return Math.abs(state.position - target) < 0.5 && Math.abs(state.velocity) < 10;
}

const MAX_FRAME_MS = 64;
const FIRST_FRAME_MS = 16;

export function runSpring(from: SpringState, target: number, config: SpringConfig, onFrame: (state: SpringState) => void): () => void {
  let state = from;
  let last: number | null = null;
  let frame = 0;
  const tick = (now: number): void => {
    const dt = last === null ? FIRST_FRAME_MS : Math.min(now - last, MAX_FRAME_MS);
    last = now;
    state = stepSpring(state, target, config, dt);
    const rest = isSettled(state, target);
    if (rest) state = { position: target, velocity: 0 };
    onFrame(state);
    if (!rest) frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(frame);
}

export interface PointerSample {
  readonly t: number;
  readonly x: number;
}

export const VELOCITY_WINDOW_MS = 100;

export function trackVelocity(samples: readonly PointerSample[], sample: PointerSample): { readonly samples: readonly PointerSample[]; readonly velocity: number } {
  const kept = [...samples.filter((s) => sample.t - s.t <= VELOCITY_WINDOW_MS), sample];
  const first = kept[0] ?? sample;
  const dt = sample.t - first.t;
  return { samples: kept, velocity: dt > 0 ? ((sample.x - first.x) / dt) * 1000 : 0 };
}
