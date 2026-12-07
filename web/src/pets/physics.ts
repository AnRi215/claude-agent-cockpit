export const SWING_MAX = (35 * Math.PI) / 180;
export const SWING_FULL_SPEED = 1100;
export const SWING_STIFFNESS = 60;
export const SWING_DAMPING = 7;
export const THROW_WINDOW_MS = 80;
export const THROW_MAX = 2600;
export const GRAVITY = 2400;
export const AIR_DRAG = 0.5;
export const BOUNCE = 0.55;
export const CATCH_SPEED = 950;
export const PASS_DAMPING = 0.72;
export const FLOOR = "floor";

export interface Swing {
  angle: number;
  omega: number;
}

export function stepSwing(swing: Swing, cursorVx: number, dtMs: number): Swing {
  const dt = Math.max(0, Math.min(0.05, dtMs / 1000));
  const target = Math.max(-SWING_MAX, Math.min(SWING_MAX, (-cursorVx / SWING_FULL_SPEED) * SWING_MAX));
  const omega = swing.omega + ((target - swing.angle) * SWING_STIFFNESS - swing.omega * SWING_DAMPING) * dt;
  const angle = Math.max(-SWING_MAX, Math.min(SWING_MAX, swing.angle + omega * dt));
  return { angle, omega: Math.abs(angle) >= SWING_MAX && Math.sign(omega) === Math.sign(angle) ? 0 : omega };
}

export interface Sample {
  x: number;
  y: number;
  t: number;
}

export interface Velocity {
  vx: number;
  vy: number;
}

export function throwVelocity(samples: readonly Sample[], now: number, windowMs: number = THROW_WINDOW_MS): Velocity {
  const recent = samples.filter((s) => now - s.t <= windowMs);
  const first = recent[0];
  const last = recent[recent.length - 1];
  if (!first || !last || last.t - first.t < 4) return { vx: 0, vy: 0 };
  const dt = (last.t - first.t) / 1000;
  let vx = (last.x - first.x) / dt;
  let vy = (last.y - first.y) / dt;
  const speed = Math.hypot(vx, vy);
  if (speed > THROW_MAX) {
    vx = (vx / speed) * THROW_MAX;
    vy = (vy / speed) * THROW_MAX;
  }
  return { vx, vy };
}

export interface Ledge {
  id: string;
  x1: number;
  x2: number;
  y: number;
}

export interface Body {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface Bounds {
  width: number;
  floor: number;
}

export interface FlightStep {
  body: Body;
  caught: Ledge | null;
  missed: Ledge | null;
}

export function stepFlight(body: Body, dtMs: number, bounds: Bounds, ledges: readonly Ledge[], catchSpeed: number = CATCH_SPEED): FlightStep {
  const dt = Math.max(0, Math.min(0.034, dtMs / 1000));
  const drag = Math.max(0, 1 - AIR_DRAG * dt);
  let vx = body.vx * drag;
  let vy = body.vy * drag + GRAVITY * dt;
  let x = body.x + vx * dt;
  let y = body.y + vy * dt;
  if (x < 0) {
    x = -x;
    vx = -vx * BOUNCE;
  } else if (x > bounds.width) {
    x = 2 * bounds.width - x;
    vx = -vx * BOUNCE;
  }
  if (y < 0) {
    y = -y;
    vy = -vy * BOUNCE;
  }
  if (y >= bounds.floor) {
    return { body: { x, y: bounds.floor, vx: 0, vy: 0 }, caught: { id: FLOOR, x1: 0, x2: bounds.width, y: bounds.floor }, missed: null };
  }
  let missed: Ledge | null = null;
  if (vy > 0) {
    const crossed = ledges.filter((l) => body.y < l.y && y >= l.y && x >= l.x1 && x <= l.x2).sort((a, b) => a.y - b.y);
    for (const ledge of crossed) {
      if (Math.hypot(vx, vy) < catchSpeed) return { body: { x, y: ledge.y, vx: 0, vy: 0 }, caught: ledge, missed };
      vx *= PASS_DAMPING;
      vy *= PASS_DAMPING;
      missed = ledge;
    }
  }
  return { body: { x, y, vx, vy }, caught: null, missed };
}

export interface Flight {
  caught: Ledge;
  missed: string[];
  ms: number;
}

export function flyUntilCaught(start: Body, bounds: Bounds, ledges: readonly Ledge[], stepMs = 16, limitMs = 20000, catchSpeed: number = CATCH_SPEED): Flight {
  let body = start;
  const missed: string[] = [];
  for (let ms = stepMs; ms <= limitMs; ms += stepMs) {
    const step = stepFlight(body, stepMs, bounds, ledges, catchSpeed);
    if (step.missed) missed.push(step.missed.id);
    if (step.caught) return { caught: step.caught, missed, ms };
    body = step.body;
  }
  return { caught: { id: FLOOR, x1: 0, x2: bounds.width, y: bounds.floor }, missed, ms: limitMs };
}

export function hitTest(px: number, py: number, box: { x: number; y: number; w: number; h: number }, pad = 4): boolean {
  return px >= box.x - box.w / 2 - pad && px <= box.x + box.w / 2 + pad && py >= box.y - box.h - pad && py <= box.y + pad;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

function carryAxis(value: number, fromStart: number, fromSize: number, toStart: number, toSize: number, stretch: boolean): number {
  const fromEnd = fromStart + fromSize;
  const toEnd = toStart + toSize;
  if (value <= fromStart) return toStart + (value - fromStart);
  if (value >= fromEnd) return toEnd + (value - fromEnd);
  if (stretch && fromSize > 0) return toStart + ((value - fromStart) / fromSize) * toSize;
  const next = value - fromStart <= fromEnd - value ? toStart + (value - fromStart) : toEnd + (value - fromEnd);
  return Math.max(toStart, Math.min(toEnd, next));
}

export function carry(point: Point, from: Box, to: Box): Point {
  return {
    x: carryAxis(point.x, from.left, from.width, to.left, to.width, true),
    y: carryAxis(point.y, from.top, from.height, to.top, to.height, false)
  };
}

export function sameBox(a: Box, b: Box, tolerance = 0.01): boolean {
  return Math.abs(a.left - b.left) <= tolerance && Math.abs(a.top - b.top) <= tolerance && Math.abs(a.width - b.width) <= tolerance && Math.abs(a.height - b.height) <= tolerance;
}

export function parseTranslate(transform: string): Point | null {
  const match = /^matrix(3d)?\(([^)]+)\)$/.exec(transform.trim());
  if (!match) return null;
  const parts = (match[2] ?? "").split(",").map((p) => Number(p.trim()));
  const x = match[1] ? parts[12] : parts[4];
  const y = match[1] ? parts[13] : parts[5];
  if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

export function clipLedge(ledge: Ledge, min: number, max: number): Ledge | null {
  const x1 = Math.max(ledge.x1, min);
  const x2 = Math.min(ledge.x2, max);
  return x2 - x1 < 1 ? null : { ...ledge, x1, x2 };
}

export const DROP_HOP = 240;

export function dropBody(feet: Point, reach: number, drift = 0): Body {
  return { x: feet.x, y: feet.y - reach, vx: drift, vy: -DROP_HOP };
}
