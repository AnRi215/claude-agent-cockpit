import {
  BOWL,
  BOWL_GLINTS,
  BOWL_GLINT_MS,
  BOWL_GLINT_SHOWN_MS,
  BOWL_H,
  BOWL_HIT,
  BOWL_TOKEN_SLOT,
  BOWL_W,
  FEED_BURSTS,
  FEED_EFFECTS,
  FEED_FRAMES,
  FEED_MS,
  FEED_SCALE,
  MOUTH,
  PIPS,
  TOKEN,
  TOKEN_H,
  TOKEN_SPIN_MS,
  TOKEN_W,
  TOKENS_TO_FULL,
  feedFrameAt,
  type BowlId,
  type Burst,
  type FeedAnimId,
  type FeedEffectId
} from "./feed-sprites";
import { FLOOR, flyUntilCaught, hitTest, stepFlight, type Body, type Box, type Ledge } from "./physics";
import { hashSeed, mulberry32, type Rng } from "./scheduler";
import { EFFECTS, SPRITE_W, type Grid, type Tint } from "./sprites";

/*
 * Feeding: a bowl of tokens the user opens with "y". Clawds walk over, queue in slots on both sides of the bowl,
 * eat tokens the user drags onto them, and go home after five. The pure helpers at the top carry the rules
 * (slots, counters, routes, arcs); Feeder below runs them against the engine's actors through FeedHost.
 * Timings and frames follow the artist's choreography (feed-sprites.ts, FEED_MS).
 */

export type FeedPhase = "idle" | "notice" | "walk" | "wait" | "catch" | "chomp" | "munch" | "joy" | "full" | "home" | "done" | "bye" | "back";

export interface Point {
  x: number;
  y: number;
}

export const WALK_SPEED = 36;
export const WANT_SPEED = WALK_SPEED * 1.25;
export const FULL_SPEED = WALK_SPEED * 0.7;
export const SLOT_GAP = 6;
export const MAX_RINGS = 7;
export const DEFAULT_PET_W = SPRITE_W * 1.8;
export const BOWL_PX_W = BOWL_W * FEED_SCALE;
export const BOWL_PX_H = BOWL_H * FEED_SCALE;
export const BOWL_HALF = BOWL_PX_W / 2;
export const AUTO_CLOSE_MS = 4000;
export const KEEP_CLAIM_MS = 3000;
export const RETARGET_MS = 250;
export const FADE_MS = 120;
export const STILL_EAT_MS = 500;
export const STILL_YUM_MS = 700;
export const STILL_FULL_MS = 1500;
const PUFF_MS = 320;
const REST_AFTER_FALL_MS = 1400;
const SHUFFLE_FIRST_MS = 300;
const SHUFFLE_NEXT_MS = 150;
const PIP_FADE_MS = 300;
const HEAP_ROWS = 5;
const NEVER = -1e9;
const CATCH_MS = FEED_MS.tokenToMouth;
const SWALLOW_MS = 210;
const BOWL_TINT_BODY = "#a3a8ae";

const CATCHING: ReadonlySet<FeedPhase> = new Set<FeedPhase>(["idle", "notice", "walk", "wait", "joy"]);
const DRIVEN: ReadonlySet<FeedPhase> = new Set<FeedPhase>(["notice", "walk", "wait", "catch", "chomp", "munch", "joy", "full", "home", "bye", "back"]);
const EATING: ReadonlySet<FeedPhase> = new Set<FeedPhase>(["catch", "chomp", "munch", "joy"]);

/* ---------- pure rules ---------- */

export function hungryMood(state: string): boolean {
  return state !== "error" && state !== "sleeping";
}

export function canCatch(phase: FeedPhase, eaten: number): boolean {
  return eaten < TOKENS_TO_FULL && CATCHING.has(phase);
}

export function isDriven(phase: FeedPhase): boolean {
  return DRIVEN.has(phase);
}

export function meal(eaten: number): { eaten: number; full: boolean } {
  const next = Math.min(TOKENS_TO_FULL, eaten + 1);
  return { eaten: next, full: next >= TOKENS_TO_FULL };
}

export interface Slot {
  side: 1 | -1;
  ring: number;
  x: number;
  y: number;
  ledge: string;
}

export function slotKey(side: 1 | -1, ring: number): string {
  return `${side}:${ring}`;
}

/* Centre offset of ring `ring` from the bowl centre; widths[j] is the width of the Clawd standing in ring j. */
export function slotOffset(ring: number, widths: readonly number[]): number {
  let off = BOWL_HALF + SLOT_GAP;
  for (let j = 0; j < ring; j += 1) off += (widths[j] ?? DEFAULT_PET_W) + SLOT_GAP;
  return off + (widths[ring] ?? DEFAULT_PET_W) / 2;
}

/* Slots alternate right and left of the bowl on its ledge, and continue onto neighbouring ledges at the same height.
   A slot that does not fit a ledge, or leaves the viewport, is dropped. */
export function layoutSlots(bowl: { x: number; ledge: Ledge }, ledges: readonly Ledge[], viewW: number, widthOf: (side: 1 | -1, ring: number) => number = () => DEFAULT_PET_W, rings = MAX_RINGS): Slot[] {
  const out: Slot[] = [];
  for (const side of [1, -1] as const) {
    const widths: number[] = [];
    for (let ring = 0; ring < rings; ring += 1) widths.push(widthOf(side, ring));
    for (let ring = 0; ring < rings; ring += 1) {
      const w = widths[ring] ?? DEFAULT_PET_W;
      const x = bowl.x + side * slotOffset(ring, widths);
      if (x - w / 2 < 0 || x + w / 2 > viewW) break;
      const fits = (l: Ledge) => x - w / 2 >= l.x1 - 0.5 && x + w / 2 <= l.x2 + 0.5;
      const host = fits(bowl.ledge) ? bowl.ledge : ledges.find((l) => Math.abs(l.y - bowl.ledge.y) <= 6 && fits(l));
      if (!host) continue;
      out.push({ side, ring, x, y: host.y, ledge: host.id });
    }
  }
  return out;
}

export function nearestFree(slots: readonly Slot[], taken: ReadonlySet<string>, at: Point): Slot | null {
  let best: Slot | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  for (const s of slots) {
    if (taken.has(slotKey(s.side, s.ring))) continue;
    const d = Math.hypot(s.x - at.x, (s.y - at.y) * 2) + s.ring * 4;
    if (d < bestD) {
      best = s;
      bestD = d;
    }
  }
  return best;
}

/* The next shuffle on one side: the innermost free slot, filled by the nearest movable Clawd further out. */
export function compactSide(slots: readonly Slot[], claims: ReadonlyMap<string, string>, side: 1 | -1, movable: (id: string) => boolean): { id: string; to: Slot } | null {
  const mine = slots.filter((s) => s.side === side).sort((a, b) => a.ring - b.ring);
  const free = mine.find((s) => !claims.has(slotKey(side, s.ring)));
  if (!free) return null;
  for (const s of mine) {
    if (s.ring <= free.ring) continue;
    const id = claims.get(slotKey(side, s.ring));
    if (id === undefined) continue;
    return movable(id) ? { id, to: free } : null;
  }
  return null;
}

export function easeInOut(u: number): number {
  const t = Math.max(0, Math.min(1, u));
  return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
}

export function returnFlight(from: Point, to: Point): { ms: number; height: number } {
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  return { ms: Math.min(FEED_MS.tokenReturnMax, FEED_MS.tokenReturnMin + d * 0.6), height: 24 + d * 0.15 };
}

export function arcAt(from: Point, to: Point, flight: { ms: number; height: number }, t: number): Point {
  const u = Math.max(0, Math.min(1, t / flight.ms));
  return { x: from.x + (to.x - from.x) * easeInOut(u), y: from.y + (to.y - from.y) * u - 4 * flight.height * u * (1 - u) };
}

export function hopFor(dx: number, rise: number): { ms: number; height: number } {
  return { ms: Math.max(380, Math.min(950, Math.hypot(dx, rise) * 5)), height: 14 + Math.abs(rise) * 0.12 };
}

/* Where the bowl appears: on the column top nearest the middle of the screen, else on the floor right of the master. */
export function bowlSpot(ledges: readonly Ledge[], viewW: number, viewH: number, master: Box | null): { x: number; y: number; ledge: string } {
  const centre = viewW / 2;
  let best: Ledge | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  for (const l of ledges) {
    if (!l.id.startsWith("tile:") || l.x2 - l.x1 < BOWL_PX_W + 16) continue;
    const d = Math.abs((l.x1 + l.x2) / 2 - centre);
    if (d < bestD) {
      best = l;
      bestD = d;
    }
  }
  if (best) return { x: (best.x1 + best.x2) / 2, y: best.y, ledge: best.id };
  const left = master ? Math.min(viewW, master.left + master.width) : 0;
  return { x: (left + viewW) / 2, y: viewH, ledge: FLOOR };
}

export interface Spot {
  x: number;
  y: number;
  ledge: Ledge;
}

export type Leg = { kind: "walk" | "hop"; x: number; y: number; ledge: Ledge; last: boolean };

function within(l: Ledge, x: number, half: number): number {
  return l.x2 - l.x1 >= half * 2 ? Math.max(l.x1 + half, Math.min(l.x2 - half, x)) : (l.x1 + l.x2) / 2;
}

/* One leg of the way from `at` (standing on `cur`) to `target`: walk along the ledge, walk over a narrow seam
   to a ledge at the same height, or walk to the edge nearest the target and hop over. */
export function nextLeg(at: Point, cur: Ledge, target: Spot, half: number): Leg {
  const tl = target.ledge;
  if (cur.id === tl.id && Math.abs(cur.y - tl.y) <= 6) return { kind: "walk", x: target.x, y: target.y, ledge: tl, last: true };
  const gap = tl.x1 > cur.x2 ? tl.x1 - cur.x2 : cur.x1 > tl.x2 ? cur.x1 - tl.x2 : 0;
  if (Math.abs(cur.y - tl.y) <= 6 && gap <= 24 && cur.x2 > cur.x1) return { kind: "walk", x: target.x, y: target.y, ledge: tl, last: true };
  const edge = within(cur, target.x, half);
  if (Math.abs(at.x - edge) > 0.75) return { kind: "walk", x: edge, y: cur.y, ledge: cur, last: false };
  const entry = within(tl, edge, half);
  const last = Math.abs(entry - target.x) <= 0.75;
  return { kind: "hop", x: last ? target.x : entry, y: target.y, ledge: tl, last };
}

/* ---------- host contract ---------- */

/* The parts of an engine actor the feeding code reads and moves. */
export interface FeedPet {
  readonly id: string;
  readonly master: boolean;
  readonly scale: number;
  readonly w: number;
  readonly h: number;
  readonly tint: Tint;
  readonly mood: { readonly state: string };
  readonly retired: boolean;
  readonly air: object | null;
  readonly landing: object | null;
  readonly landedAt: number;
  readonly gesture: string | null;
  x: number;
  y: number;
  facing: 1 | -1;
  side: string;
  sink: number;
  lift: number;
  moving: boolean;
  rest: string | null;
  visible: boolean;
  flash: number;
  puff: number;
  attachRef: string | null;
  attach: Box | null;
}

export interface FeedHost {
  pets(): Iterable<FeedPet>;
  ledges(): readonly Ledge[];
  rect(ref: string): Box | null;
  view(): { w: number; h: number };
  master(): Box | null;
  still(): boolean;
  light(): boolean;
  ink(): string;
  now(): number;
  home(a: FeedPet): { x: number; y: number; ref: string } | null;
  release(a: FeedPet, settle: boolean): void;
  sprite(key: string, grid: Grid, tint: Tint): CanvasImageSource & { width: number; height: number };
  clip(ref: string | null): { left: number; right: number } | null;
  avoid(): Box | null;
  closed(): void;
}

interface Hop {
  fx: number;
  fy: number;
  tx: number;
  ty: number;
  ms: number;
  height: number;
  pre: number;
  t: number;
  ledge: Ledge;
}

interface Fed {
  id: string;
  eaten: number;
  phase: FeedPhase;
  since: number;
  delay: number;
  slot: string | null;
  hop: Hop | null;
  walkT: number;
  skipIn: number;
  skipT: number;
  pipAt: number;
  flashAt: number;
  fadeAt: number;
  lostAt: number | null;
  from: Point | null;
  turnAt: number;
  placedAt: number;
  placed: string;
  rng: Rng;
}

interface Token {
  mode: "held" | "fly" | "fade";
  pointer: number;
  x: number;
  y: number;
  tx: number;
  ty: number;
  at: number;
  from: Point;
  flight: { ms: number; height: number };
}

interface Particle {
  effect: FeedEffectId | "spark" | "star" | "dot";
  x: number;
  y: number;
  vx: number;
  vy: number;
  g: number;
  at: number;
  life: number;
  scale: number;
  tint: Tint;
}

interface Pending {
  at: number;
  pet: string;
  burst: Burst;
}

interface Bowl {
  x: number;
  y: number;
  ref: string | null;
  fx: number;
  dy: number;
  held: { pointer: number; dx: number; dy: number } | null;
  body: Body | null;
  openedAt: number;
  closedAt: number | null;
  landedAt: number;
  dipAt: number;
  sparkAt: number;
  puffAt: number;
}

export interface FeedFrame {
  anim: FeedAnimId;
  index: number;
}

/* ---------- the feeder ---------- */

export class Feeder {
  private readonly host: FeedHost;
  private clock = 0;
  private isOpen = false;
  private placed = false;
  private openings = 0;
  private readonly fed = new Map<string, Fed>();
  private readonly claims = new Map<string, string>();
  private slots: Slot[] = [];
  private readonly shuffle: Record<string, number | null> = { "1": null, "-1": null };
  private readonly shakes = new Map<string, { at: number; facing: 1 | -1 }>();
  private tokens: Token[] = [];
  private held: Token | null = null;
  private particles: Particle[] = [];
  private pending: Pending[] = [];
  private hoverId: string | null = null;
  private allFullAt: number | null = null;
  private all: Ledge[] = [];
  private floor: Ledge = { id: FLOOR, x1: 0, x2: 0, y: 0 };
  readonly bowl: Bowl = { x: 0, y: 0, ref: null, fx: 0.5, dy: 0, held: null, body: null, openedAt: 0, closedAt: null, landedAt: NEVER, dipAt: NEVER, sparkAt: NEVER, puffAt: NEVER };

  constructor(host: FeedHost) {
    this.host = host;
  }

  get opened(): boolean {
    return this.isOpen;
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.openings += 1;
    this.placed = false;
    this.allFullAt = null;
    this.bowl.closedAt = null;
    this.bowl.openedAt = this.clock;
    this.bowl.held = null;
    this.bowl.body = null;
    this.claims.clear();
    for (const f of [...this.fed.values()]) {
      if (!isDriven(f.phase)) {
        this.fed.delete(f.id);
        continue;
      }
      f.eaten = 0;
      f.slot = null;
      f.hop = null;
      f.fadeAt = NEVER;
      if (!EATING.has(f.phase) || f.phase === "joy") this.enter(f, "walk");
    }
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.bowl.closedAt = this.clock;
    this.bowl.held = null;
    this.allFullAt = null;
    if (this.held) this.fade(this.held);
    this.held = null;
    for (const t of this.tokens) if (t.mode === "fly") this.fade(t);
    this.claims.clear();
    for (const f of [...this.fed.values()]) {
      f.slot = null;
      f.fadeAt = this.clock;
      if (f.phase === "idle" || f.phase === "done") this.fed.delete(f.id);
      else if (this.host.still()) this.enter(f, "back");
      else if (f.phase === "notice" || f.phase === "walk" || f.phase === "wait") {
        f.hop = null;
        this.enter(f, "bye");
        const a = this.pet(f.id);
        if (a) a.lift = 0;
      }
    }
  }

  /* True once the bowl is gone and every Clawd has been handed back to the engine. */
  finished(): boolean {
    return !this.isOpen && this.bowl.closedAt !== null && this.clock - this.bowl.closedAt >= FEED_MS.bowlPopOut && this.fed.size === 0 && this.tokens.length === 0;
  }

  /* ---------- per tick ---------- */

  update(dt: number): void {
    this.clock += dt;
    const view = this.host.view();
    if (view.w <= 0 || view.h <= 0) return;
    this.floor = { id: FLOOR, x1: 0, x2: view.w, y: view.h };
    this.all = [...this.host.ledges(), this.floor];
    if (this.isOpen && !this.placed) this.place();
    this.moveBowl(dt);
    this.moveTokens(dt);
    this.moveParticles(dt);
    this.prune();
    if (this.isOpen) this.enlist();
    this.layout();
    this.turnToToken();
    this.shake();
    this.autoClose();
  }

  private place(): void {
    const ledges = this.all.filter((l) => l.id !== FLOOR);
    const view = this.host.view();
    const spot = bowlSpot(ledges, view.w, view.h, this.host.master());
    this.bowl.x = spot.x;
    this.bowl.y = spot.y;
    this.anchor(spot.ledge);
    this.bowl.landedAt = this.clock - RETARGET_MS;
    this.placed = true;
  }

  private anchor(ref: string): void {
    const r = this.host.rect(ref);
    if (!r) {
      this.bowl.ref = null;
      return;
    }
    this.bowl.ref = ref;
    this.bowl.fx = r.width > 0 ? (this.bowl.x - r.left) / r.width : 0;
    this.bowl.dy = this.bowl.y - r.top;
  }

  private moveBowl(dt: number): void {
    const b = this.bowl;
    if (b.held || !this.placed) return;
    if (b.body) {
      const view = this.host.view();
      const ledges = this.all.filter((l) => l.id !== FLOOR);
      if (this.host.still()) {
        this.landBowl(flyUntilCaught(b.body, { width: view.w, floor: view.h }, ledges, 16, 20000, Number.POSITIVE_INFINITY).caught);
        return;
      }
      const step = stepFlight(b.body, dt, { width: view.w, floor: view.h }, ledges, Number.POSITIVE_INFINITY);
      b.body = step.body;
      b.x = step.body.x;
      b.y = step.body.y;
      if (step.caught) this.landBowl(step.caught);
      return;
    }
    if (!b.ref) return;
    const r = this.host.rect(b.ref);
    if (r) {
      b.x = r.left + b.fx * r.width;
      b.y = r.top + b.dy;
      return;
    }
    b.ref = null;
    b.body = { x: b.x, y: b.y - 1, vx: 0, vy: 0 };
  }

  private landBowl(ledge: Ledge): void {
    const b = this.bowl;
    b.body = null;
    b.x = within(ledge, b.x, BOWL_HALF);
    b.y = ledge.y;
    this.anchor(ledge.id);
    b.landedAt = this.clock;
    b.puffAt = this.host.still() ? NEVER : this.clock;
  }

  private settled(): boolean {
    const b = this.bowl;
    return this.placed && !b.held && !b.body && this.clock - b.landedAt >= RETARGET_MS;
  }

  private heap(): Point {
    const b = this.bowl;
    return { x: b.x - BOWL_HALF + (BOWL_TOKEN_SLOT.x + 0.5) * FEED_SCALE, y: b.y - BOWL_PX_H + (BOWL_TOKEN_SLOT.y + 0.5) * FEED_SCALE };
  }

  private moveTokens(dt: number): void {
    const still = this.host.still();
    const t = this.held;
    if (t) {
      if (still) {
        t.x = t.tx;
        t.y = t.ty;
      } else {
        const k = 1 - Math.exp(-dt / 60);
        t.x += (t.tx - t.x) * k;
        t.y += (t.ty - t.y) * k;
      }
    }
    const keep: Token[] = [];
    for (const tok of this.tokens) {
      const age = this.clock - tok.at;
      if (tok.mode === "fade") {
        if (age < FADE_MS) keep.push(tok);
        continue;
      }
      if (tok.mode === "fly") {
        if (age < tok.flight.ms) {
          const p = arcAt(tok.from, this.isOpen ? this.heap() : { x: tok.tx, y: tok.ty }, tok.flight, age);
          tok.x = p.x;
          tok.y = p.y;
          keep.push(tok);
          continue;
        }
        if (this.isOpen) {
          this.bowl.dipAt = this.clock;
          this.bowl.sparkAt = this.clock;
        }
      }
    }
    this.tokens = keep;
  }

  private moveParticles(dt: number): void {
    if (this.pending.length > 0) {
      const due = this.pending.filter((p) => p.at <= this.clock);
      if (due.length > 0) {
        this.pending = this.pending.filter((p) => p.at > this.clock);
        for (const p of due) this.emit(p.pet, p.burst);
      }
    }
    if (this.particles.length === 0) return;
    const s = dt / 1000;
    this.particles = this.particles.filter((p) => {
      p.vy += p.g * s;
      p.x += p.vx * s;
      p.y += p.vy * s;
      return this.clock - p.at < p.life;
    });
  }

  private prune(): void {
    const free = new Set<string>();
    for (const a of this.host.pets()) {
      const f = this.fed.get(a.id);
      if (!f) continue;
      free.add(a.id);
      if (a.retired) {
        this.forget(f);
        continue;
      }
      if (a.air) f.hop = null;
      const loose = !a.visible || a.side !== "top" || a.air !== null || a.landing !== null;
      if (!loose) f.lostAt = null;
      else if (f.lostAt === null) f.lostAt = this.clock;
      else if (this.clock - f.lostAt > KEEP_CLAIM_MS) this.unclaim(f);
    }
    for (const f of [...this.fed.values()]) if (!free.has(f.id)) this.forget(f);
  }

  private enlist(): void {
    for (const a of this.host.pets()) {
      if (this.fed.has(a.id) || a.retired || !a.visible || !hungryMood(a.mood.state)) continue;
      const rng = mulberry32(hashSeed(a.id) ^ (this.openings * 7919));
      const [lo, hi] = FEED_MS.noticeDelay;
      this.fed.set(a.id, {
        id: a.id,
        eaten: 0,
        phase: "idle",
        since: this.clock,
        delay: lo + rng() * (hi - lo),
        slot: null,
        hop: null,
        walkT: 0,
        skipIn: 2200 + rng() * 1200,
        skipT: -1,
        pipAt: NEVER,
        flashAt: NEVER,
        fadeAt: NEVER,
        lostAt: null,
        from: null,
        turnAt: NEVER,
        placedAt: NEVER,
        placed: "",
        rng
      });
    }
  }

  private layout(): void {
    if (!this.placed) return;
    if (this.settled() || this.slots.length === 0) {
      const b = this.bowl;
      const ledge = this.all.find((l) => l.id === b.ref && Math.abs(l.y - b.y) <= 2) ?? { id: b.ref ?? "", x1: b.x - BOWL_HALF, x2: b.x + BOWL_HALF, y: b.y };
      const widthOf = (side: 1 | -1, ring: number) => {
        const id = this.claims.get(slotKey(side, ring));
        const a = id ? this.pet(id) : null;
        return a ? a.w : DEFAULT_PET_W;
      };
      this.slots = layoutSlots({ x: b.x, ledge }, this.all, this.host.view().w, widthOf);
    }
    const valid = new Set(this.slots.map((s) => slotKey(s.side, s.ring)));
    for (const [key, id] of [...this.claims]) {
      const f = this.fed.get(id);
      if (!f || f.slot !== key || !valid.has(key)) {
        this.claims.delete(key);
        if (f && f.slot === key) f.slot = null;
      }
    }
    if (!this.isOpen || this.host.still() || !this.settled()) return;
    for (const side of [1, -1] as const) {
      const move = compactSide(this.slots, this.claims, side, (id) => this.fed.get(id)?.phase === "wait");
      const key = String(side);
      if (!move) {
        this.shuffle[key] = null;
        continue;
      }
      const due = this.shuffle[key];
      if (due === null || due === undefined) this.shuffle[key] = this.clock + SHUFFLE_FIRST_MS;
      else if (this.clock >= due) {
        const f = this.fed.get(move.id);
        if (f) this.claim(f, move.to);
        this.shuffle[key] = this.clock + SHUFFLE_NEXT_MS;
      }
    }
  }

  private turnToToken(): void {
    const t = this.held;
    this.hoverId = null;
    if (!t) return;
    const under = this.petAt(t.tx, t.ty);
    if (under) {
      const f = this.fed.get(under.id);
      if (f && canCatch(f.phase, f.eaten) && f.phase !== "idle") this.hoverId = under.id;
    }
    for (const f of this.fed.values()) {
      if (f.phase !== "wait") continue;
      const a = this.pet(f.id);
      if (!a) continue;
      const want: 1 | -1 = t.x >= a.x ? 1 : -1;
      if (want !== a.facing && this.clock - f.turnAt >= 150) {
        a.facing = want;
        f.turnAt = this.clock;
      }
    }
  }

  private shake(): void {
    for (const [id, s] of [...this.shakes]) {
      const a = this.pet(id);
      const t = this.clock - s.at;
      if (!a || t >= 180) {
        if (a) a.facing = s.facing;
        this.shakes.delete(id);
        continue;
      }
      a.facing = t < 90 ? (-s.facing as 1 | -1) : s.facing;
    }
  }

  private autoClose(): void {
    if (!this.isOpen) return;
    let candidates = 0;
    let full = 0;
    for (const a of this.host.pets()) {
      if (a.retired || !a.visible || !hungryMood(a.mood.state)) continue;
      candidates += 1;
      if ((this.fed.get(a.id)?.eaten ?? 0) >= TOKENS_TO_FULL) full += 1;
    }
    if (candidates === 0 || full < candidates) {
      this.allFullAt = null;
      return;
    }
    if (this.allFullAt === null) this.allFullAt = this.clock;
    else if (this.clock - this.allFullAt >= AUTO_CLOSE_MS) {
      this.close();
      this.host.closed();
    }
  }

  /* ---------- records ---------- */

  private pet(id: string): FeedPet | null {
    for (const a of this.host.pets()) if (a.id === id) return a;
    return null;
  }

  private enter(f: Fed, phase: FeedPhase): void {
    f.phase = phase;
    f.since = this.clock;
    f.walkT = 0;
  }

  private claim(f: Fed, slot: Slot): void {
    this.unclaim(f);
    const key = slotKey(slot.side, slot.ring);
    this.claims.set(key, f.id);
    f.slot = key;
  }

  private unclaim(f: Fed): void {
    if (f.slot && this.claims.get(f.slot) === f.id) this.claims.delete(f.slot);
    f.slot = null;
  }

  private forget(f: Fed): void {
    this.unclaim(f);
    this.fed.delete(f.id);
    this.pending = this.pending.filter((p) => p.pet !== f.id);
  }

  private claimNearest(f: Fed, a: FeedPet): boolean {
    if (f.slot) return true;
    const slot = nearestFree(this.slots, new Set(this.claims.keys()), { x: a.x, y: a.y });
    if (!slot) return false;
    this.claim(f, slot);
    return true;
  }

  private slotSpot(f: Fed): Spot | null {
    if (!f.slot) return null;
    const s = this.slots.find((x) => slotKey(x.side, x.ring) === f.slot);
    if (!s) return null;
    const ledge = this.all.find((l) => l.id === s.ledge) ?? { id: s.ledge, x1: s.x, x2: s.x, y: s.y };
    return { x: s.x, y: s.y, ledge };
  }

  private homeSpot(a: FeedPet): Spot | null {
    const home = this.host.home(a);
    if (!home) return null;
    const ledge = this.all.find((l) => l.id === home.ref) ?? { id: home.ref, x1: home.x, x2: home.x, y: home.y };
    return { x: within(ledge, home.x, a.w / 2), y: ledge.y, ledge };
  }

  private ledgeOf(a: FeedPet): Ledge {
    const inside = (l: Ledge) => Math.abs(l.y - a.y) <= 3 && a.x >= l.x1 - 2 && a.x <= l.x2 + 2;
    const own = this.all.find((l) => l.id === a.attachRef && inside(l));
    if (own) return own;
    let best: Ledge | null = null;
    for (const l of this.all) if (inside(l) && (!best || Math.abs(l.y - a.y) < Math.abs(best.y - a.y))) best = l;
    return best ?? { id: "", x1: a.x, x2: a.x, y: a.y };
  }

  private attachTo(a: FeedPet, ledge: Ledge): void {
    if (!ledge.id || a.attachRef === ledge.id) return;
    const r = this.host.rect(ledge.id);
    if (!r) return;
    a.attachRef = ledge.id;
    a.attach = r;
  }

  private faceBowl(a: FeedPet): void {
    if (Math.abs(this.bowl.x - a.x) > 1) a.facing = this.bowl.x > a.x ? 1 : -1;
  }

  /* ---------- anim mode: one Clawd per frame ---------- */

  /* Moves `a` for this frame; false hands the frame back to the engine's own plan. */
  drive(a: FeedPet, dt: number): boolean {
    const f = this.fed.get(a.id);
    if (!f || a.retired) return false;
    if (!a.visible || a.side !== "top" || a.sink > 0 || a.air || a.landing) return false;
    if (this.host.now() - a.landedAt < REST_AFTER_FALL_MS) return false;
    if (!hungryMood(a.mood.state) && f.phase !== "done" && f.phase !== "idle") {
      this.unclaim(f);
      f.hop = null;
      a.lift = 0;
      if (f.phase === "bye" || f.phase === "back" || !this.isOpen) this.forget(f);
      else this.enter(f, f.eaten >= TOKENS_TO_FULL ? "done" : "idle");
      this.host.release(a, false);
      return false;
    }
    if (f.phase === "done") return false;
    if (f.phase === "idle" && (!this.isOpen || !this.placed || a.lift > 0 || this.clock - f.since < f.delay)) return false;
    a.rest = null;
    switch (f.phase) {
      case "idle": {
        this.enter(f, "notice");
        this.faceBowl(a);
        a.flash = FEED_MS.noticeHop;
        a.moving = false;
        return true;
      }
      case "notice": {
        const u = Math.min(1, (this.clock - f.since) / FEED_MS.noticeHop);
        a.moving = false;
        a.lift = 4 * 6 * u * (1 - u);
        if (u >= 1) {
          a.lift = 0;
          this.enter(f, "walk");
          this.claimNearest(f, a);
        }
        return true;
      }
      case "walk": {
        if (this.hoverId === a.id && !f.hop) {
          a.moving = false;
          a.lift = 0;
          return true;
        }
        if (!this.settled() && !f.hop) {
          a.moving = false;
          this.faceBowl(a);
          return true;
        }
        if (!this.claimNearest(f, a)) {
          this.enter(f, "wait");
          a.moving = false;
          return true;
        }
        const target = this.slotSpot(f);
        if (!target || this.navigate(a, f, target, WANT_SPEED, dt, 120, 1)) {
          a.moving = false;
          a.lift = 0;
          this.faceBowl(a);
          this.enter(f, "wait");
        }
        return true;
      }
      case "wait": {
        a.moving = false;
        a.lift = 0;
        if (!this.held && this.clock - f.turnAt > 150) this.faceBowl(a);
        if (!this.settled()) return true;
        if (!f.slot) this.claimNearest(f, a);
        const target = this.slotSpot(f);
        if (target && (Math.abs(target.x - a.x) > 1.5 || Math.abs(target.y - a.y) > 1.5)) this.enter(f, "walk");
        return true;
      }
      case "catch":
      case "chomp":
      case "munch":
      case "joy":
        this.eat(a, f);
        return true;
      case "full": {
        a.moving = false;
        a.lift = 0;
        if (this.clock - f.since >= FEED_MS.full + FEED_MS.lingerAfterFull) {
          this.unclaim(f);
          a.facing = this.bowl.x > a.x ? -1 : 1;
          this.enter(f, "home");
        }
        return true;
      }
      case "home":
      case "back": {
        const home = this.homeSpot(a);
        const arrived = !home || this.navigate(a, f, home, f.phase === "home" ? FULL_SPEED : WALK_SPEED, dt, 0, f.phase === "home" ? 1.15 : 1);
        if (!arrived) return true;
        a.moving = false;
        a.lift = 0;
        if (f.phase === "back" || !this.isOpen) {
          this.forget(f);
          this.host.release(a, f.phase === "home");
          return false;
        }
        this.enter(f, "done");
        f.fadeAt = this.clock;
        this.host.release(a, true);
        return false;
      }
      case "bye": {
        a.moving = false;
        a.lift = 0;
        if (this.clock - f.since >= FEED_MS.closeGoodbye) this.enter(f, "back");
        return true;
      }
    }
  }

  private eat(a: FeedPet, f: Fed): void {
    const t = this.clock - f.since;
    a.moving = false;
    a.lift = 0;
    if (f.phase === "catch") {
      if (t >= CATCH_MS) {
        this.enter(f, "chomp");
        a.puff = PUFF_MS;
      }
      return;
    }
    if (f.phase === "chomp") {
      if (t >= FEED_MS.chomp) {
        this.enter(f, "munch");
        f.eaten = meal(f.eaten).eaten;
        f.pipAt = this.clock;
        this.schedule(a, "eat");
      }
      return;
    }
    if (f.phase === "munch") {
      if (t < FEED_MS.eat) return;
      if (f.eaten >= TOKENS_TO_FULL) {
        this.enter(f, "full");
        f.flashAt = this.clock;
        this.schedule(a, "full");
      } else if (!this.isOpen) this.enter(f, "bye");
      else {
        this.enter(f, "joy");
        this.schedule(a, "yum");
      }
      return;
    }
    const hop = t < 150 ? t / 150 : t >= 300 && t < 450 ? (t - 300) / 150 : -1;
    a.lift = hop >= 0 ? 4 * 5 * hop * (1 - hop) : 0;
    if (t >= FEED_MS.yum) {
      a.lift = 0;
      this.enter(f, this.isOpen ? "walk" : "bye");
    }
  }

  private navigate(a: FeedPet, f: Fed, target: Spot, speed: number, dt: number, pre: number, hopStretch: number): boolean {
    const hop = f.hop;
    if (hop) {
      hop.t += dt;
      if (hop.t < hop.pre) {
        a.moving = false;
        a.lift = 0;
        return false;
      }
      const u = Math.min(1, (hop.t - hop.pre) / hop.ms);
      a.moving = true;
      a.x = hop.fx + (hop.tx - hop.fx) * u;
      a.y = hop.fy + (hop.ty - hop.fy) * u;
      a.lift = 4 * hop.height * u * (1 - u);
      if (Math.abs(hop.tx - hop.fx) > 1) a.facing = hop.tx > hop.fx ? 1 : -1;
      if (u < 1) return false;
      a.lift = 0;
      f.hop = null;
      this.attachTo(a, hop.ledge);
      a.puff = PUFF_MS;
      f.walkT = 0;
      return Math.abs(a.x - target.x) <= 0.75 && Math.abs(a.y - target.y) <= 0.75;
    }
    const cur = this.ledgeOf(a);
    this.attachTo(a, cur);
    const leg = nextLeg({ x: a.x, y: a.y }, cur, target, a.w / 2);
    if (leg.kind === "hop") {
      const { ms, height } = hopFor(leg.x - a.x, leg.y - a.y);
      f.hop = { fx: a.x, fy: a.y, tx: leg.x, ty: leg.y, ms: ms * hopStretch, height, pre, t: 0, ledge: leg.ledge };
      a.moving = pre <= 0;
      return false;
    }
    const dx = leg.x - a.x;
    const dy = leg.y - a.y;
    const dist = Math.hypot(dx, dy);
    f.walkT += dt;
    const ease = Math.min(1, 0.25 + f.walkT / 200) * (leg.last ? Math.max(0.3, Math.min(1, dist / 12)) : 1);
    const reach = (speed * ease * dt) / 1000;
    if (Math.abs(dx) > 0.5) a.facing = dx > 0 ? 1 : -1;
    a.moving = true;
    if (dist <= Math.max(reach, 0.75)) {
      a.x = leg.x;
      a.y = leg.y;
      a.lift = 0;
      f.skipT = -1;
      if (leg.last) this.attachTo(a, leg.ledge);
      return leg.last;
    }
    a.x += (dx / dist) * reach;
    a.y += (dy / dist) * reach;
    if (f.phase === "walk") {
      f.skipIn -= dt;
      if (f.skipIn <= 0 && f.skipT < 0) {
        f.skipT = 0;
        f.skipIn = 2200 + f.rng() * 1200;
      }
      if (f.skipT >= 0) {
        f.skipT += dt;
        const u = Math.min(1, f.skipT / 220);
        a.lift = 4 * 4 * u * (1 - u);
        if (u >= 1) f.skipT = -1;
      }
    }
    return false;
  }

  private schedule(a: FeedPet, anim: FeedAnimId): void {
    if (this.host.still()) return;
    for (const burst of FEED_BURSTS[anim] ?? []) for (const at of burst.at) this.pending.push({ at: this.clock + at, pet: a.id, burst });
  }

  private mouth(a: FeedPet): Point {
    return { x: a.x + a.facing * (-a.w / 2 + (MOUTH.x + 0.5) * a.scale), y: a.y - a.h + (MOUTH.y + 0.5) * a.scale - a.lift };
  }

  private emit(id: string, burst: Burst): void {
    const a = this.pet(id);
    if (!a || !a.visible) return;
    const m = this.mouth(a);
    const s = a.scale;
    const effect = burst.effect === "crumb" && this.host.light() ? "crumbDark" : burst.effect;
    for (let i = 0; i < burst.count; i += 1) {
      const r = () => Math.random();
      const spread = (r() * 2 - 1) * burst.from.spreadX;
      this.particles.push({
        effect,
        x: m.x + a.facing * (burst.from.x + spread) * s,
        y: m.y + burst.from.y * s,
        vx: a.facing * (burst.vx[0] + r() * (burst.vx[1] - burst.vx[0])) * s,
        vy: (burst.vy[0] + r() * (burst.vy[1] - burst.vy[0])) * s,
        g: burst.gravity * s,
        at: this.clock,
        life: burst.lifeMs,
        scale: s,
        tint: a.tint
      });
    }
  }

  /* ---------- still mode: no walking, Clawds fade in at their slot and back home ---------- */

  settleStill(): void {
    if (this.isOpen && this.placed) {
      for (const a of this.host.pets()) {
        const f = this.fed.get(a.id);
        if (f && a.visible && !a.retired && hungryMood(a.mood.state) && (f.phase === "idle" || f.phase === "wait")) this.claimNearest(f, a);
      }
      for (const side of [1, -1] as const) {
        for (let guard = 0; guard < MAX_RINGS * 2; guard += 1) {
          const move = compactSide(this.slots, this.claims, side, (id) => {
            const phase = this.fed.get(id)?.phase;
            return phase === "idle" || phase === "wait";
          });
          const f = move ? this.fed.get(move.id) : undefined;
          if (!move || !f) break;
          this.claim(f, move.to);
        }
      }
    }
    for (const a of this.host.pets()) {
      const f = this.fed.get(a.id);
      if (!f || !a.visible) continue;
      if (f.phase !== "done" && f.phase !== "back" && (!hungryMood(a.mood.state) || a.retired)) {
        this.unclaim(f);
        this.enter(f, "idle");
        continue;
      }
      if (!this.isOpen && f.phase !== "done" && f.phase !== "back") this.enter(f, "back");
      if (f.phase === "home") this.enter(f, "done");
      if (f.phase === "bye") this.enter(f, "back");
      const t = this.clock - f.since;
      if (f.phase === "back") {
        if (t >= FADE_MS) {
          this.forget(f);
          this.host.release(a, false);
          continue;
        }
        this.placeStill(f, "home");
        continue;
      }
      if (f.phase === "done") {
        this.placeStill(f, "home");
        continue;
      }
      if (!this.isOpen) continue;
      if (f.phase === "munch" && t >= STILL_EAT_MS + STILL_YUM_MS) this.enter(f, "wait");
      if (f.phase === "full" && t >= STILL_EAT_MS + STILL_FULL_MS) {
        this.unclaim(f);
        this.enter(f, "done");
        this.placeStill(f, "home");
        continue;
      }
      if (f.phase !== "munch" && f.phase !== "full") {
        if (f.phase !== "wait") this.enter(f, "wait");
        if (!f.slot && this.placed) this.claimNearest(f, a);
      }
      const spot = this.slotSpot(f);
      if (spot) {
        a.x = spot.x;
        a.y = spot.y;
      }
      this.faceBowl(a);
      this.placeStill(f, spot ? `slot:${f.slot}` : "home");
    }
  }

  private placeStill(f: Fed, where: string): void {
    if (f.placed === where) return;
    f.placed = where;
    f.placedAt = this.clock;
  }

  /* ms until the still-mode picture changes next, or null when nothing is pending. */
  wake(): number | null {
    let next = Number.POSITIVE_INFINITY;
    const soon = (ms: number) => {
      if (ms > 0) next = Math.min(next, ms);
    };
    const b = this.bowl;
    if (this.clock - b.openedAt < FADE_MS) soon(30);
    if (b.closedAt !== null && this.clock - b.closedAt < FEED_MS.bowlPopOut) soon(Math.max(30, FEED_MS.bowlPopOut - (this.clock - b.closedAt)));
    if (this.clock - b.sparkAt < BOWL_GLINT_SHOWN_MS) soon(BOWL_GLINT_SHOWN_MS - (this.clock - b.sparkAt));
    if (this.tokens.length > 0) soon(30);
    for (const f of this.fed.values()) {
      const t = this.clock - f.since;
      if (this.clock - f.placedAt < FADE_MS) soon(30);
      if (f.phase === "munch") soon(t < STILL_EAT_MS ? STILL_EAT_MS - t : STILL_EAT_MS + STILL_YUM_MS - t);
      if (f.phase === "full") soon(t < STILL_EAT_MS ? STILL_EAT_MS - t : STILL_EAT_MS + STILL_FULL_MS - t);
      if (f.phase === "back") soon(Math.max(16, FADE_MS - t));
    }
    return next === Number.POSITIVE_INFINITY ? null : Math.max(16, next);
  }

  /* ---------- pointer ---------- */

  private zone(px: number, py: number): "heap" | "bowl" | null {
    const b = this.bowl;
    if (!this.isOpen || !this.placed || b.body) return null;
    const top = b.y - BOWL_PX_H;
    const cy = b.y - BOWL_PX_H / 2;
    if (Math.abs(px - b.x) > BOWL_HIT.w / 2 || Math.abs(py - cy) > BOWL_HIT.h / 2) return null;
    return py <= top + HEAP_ROWS * FEED_SCALE ? "heap" : "bowl";
  }

  hover(px: number, py: number): boolean {
    return this.zone(px, py) !== null;
  }

  busy(): boolean {
    return this.held !== null || this.bowl.held !== null;
  }

  down(px: number, py: number, pointer: number): boolean {
    if (this.busy()) return false;
    const zone = this.zone(px, py);
    if (!zone) return false;
    const b = this.bowl;
    if (zone === "bowl") {
      b.held = { pointer, dx: px - b.x, dy: py - b.y };
      b.ref = null;
      return true;
    }
    const heap = this.heap();
    this.held = { mode: "held", pointer, x: heap.x, y: heap.y, tx: px, ty: py, at: this.clock, from: heap, flight: { ms: 0, height: 0 } };
    if (this.host.still()) {
      this.held.x = px;
      this.held.y = py;
    }
    b.dipAt = this.clock;
    return true;
  }

  move(px: number, py: number, pointer: number): boolean {
    const b = this.bowl;
    if (b.held && b.held.pointer === pointer) {
      const view = this.host.view();
      b.x = Math.max(BOWL_HALF, Math.min(view.w - BOWL_HALF, px - b.held.dx));
      b.y = Math.max(BOWL_PX_H, Math.min(view.h, py - b.held.dy));
      return true;
    }
    const t = this.held;
    if (!t || t.pointer !== pointer) return false;
    t.tx = px;
    t.ty = py;
    if (this.host.still()) {
      t.x = px;
      t.y = py;
    }
    return true;
  }

  up(px: number, py: number, pointer: number): boolean {
    const b = this.bowl;
    if (b.held && b.held.pointer === pointer) {
      b.held = null;
      b.body = { x: b.x, y: b.y, vx: 0, vy: 0 };
      return true;
    }
    const t = this.held;
    if (!t || t.pointer !== pointer) return false;
    this.held = null;
    t.tx = px;
    t.ty = py;
    this.drop(t, px, py);
    return true;
  }

  /* A lost pointer (tab hidden, pets off): the token goes back without a show, the bowl drops where it is. */
  cancel(): void {
    this.held = null;
    if (this.bowl.held) {
      this.bowl.held = null;
      this.bowl.body = { x: this.bowl.x, y: this.bowl.y, vx: 0, vy: 0 };
    }
  }

  private drop(t: Token, px: number, py: number): void {
    const a = this.petAt(px, py);
    const f = a ? this.fed.get(a.id) : undefined;
    if (a && f && this.isOpen && !a.retired && hungryMood(a.mood.state) && canCatch(f.phase, f.eaten) && !f.hop && (f.phase !== "idle" || a.lift <= 0)) {
      this.feed(a, f, { x: t.x, y: t.y });
      return;
    }
    if (a && this.isOpen && !this.host.still()) this.shakes.set(a.id, { at: this.clock, facing: this.shakes.get(a.id)?.facing ?? a.facing });
    if (this.host.still() || !this.isOpen) {
      this.fade(t);
      if (this.isOpen) this.bowl.sparkAt = this.clock;
      return;
    }
    t.mode = "fly";
    t.at = this.clock;
    t.from = { x: t.x, y: t.y };
    t.flight = returnFlight(t.from, this.heap());
    this.tokens.push(t);
  }

  private fade(t: Token): void {
    t.mode = "fade";
    t.at = this.clock;
    if (!this.tokens.includes(t)) this.tokens.push(t);
  }

  private feed(a: FeedPet, f: Fed, from: Point): void {
    a.rest = null;
    a.moving = false;
    a.lift = 0;
    f.from = from;
    if (this.host.still()) {
      const next = meal(f.eaten);
      f.eaten = next.eaten;
      this.enter(f, next.full ? "full" : "munch");
      return;
    }
    this.enter(f, "catch");
  }

  petAt(px: number, py: number): FeedPet | null {
    let best: FeedPet | null = null;
    let bestD = Number.POSITIVE_INFINITY;
    for (const a of this.host.pets()) {
      if (!a.visible || a.side !== "top" || a.air || a.landing || a.sink > 0) continue;
      if (!hitTest(px, py, { x: a.x, y: a.y - a.lift, w: a.w, h: a.h }, 6)) continue;
      const d = Math.hypot(px - a.x, py - (a.y - a.h / 2));
      if (d < bestD) {
        best = a;
        bestD = d;
      }
    }
    return best;
  }

  /* ---------- what the engine paints ---------- */

  frame(a: FeedPet): FeedFrame | null {
    if (a.air || a.landing || a.gesture) return null;
    if (this.shakes.has(a.id)) return { anim: "wantWait", index: 5 };
    const f = this.fed.get(a.id);
    if (!f) return null;
    const t = this.clock - f.since;
    const still = this.host.still();
    const ring = f.slot ? Number(f.slot.split(":")[1] ?? 0) : 0;
    if (this.hoverId === a.id && (f.phase === "wait" || f.phase === "walk" || f.phase === "joy")) return { anim: "chomp", index: 0 };
    switch (f.phase) {
      case "notice":
        return { anim: "wantWait", index: 2 };
      case "walk":
        if (f.hop) return { anim: "wantWait", index: f.hop.t < f.hop.pre ? 0 : 2 };
        return a.moving ? { anim: "wantWalk", index: feedFrameAt("wantWalk", t) } : { anim: "wantWait", index: 0 };
      case "wait":
        return { anim: "wantWait", index: still ? 0 : feedFrameAt("wantWait", t + ring * 240) };
      case "catch":
        return { anim: "chomp", index: 0 };
      case "chomp":
        return { anim: "chomp", index: feedFrameAt("chomp", t) };
      case "munch":
        if (still) return t < STILL_EAT_MS ? { anim: "eat", index: 0 } : { anim: "yum", index: 3 };
        return { anim: "eat", index: feedFrameAt("eat", t) };
      case "joy":
        return { anim: "yum", index: feedFrameAt("yum", t) };
      case "full":
        if (still) return t < STILL_EAT_MS ? { anim: "eat", index: 0 } : { anim: "full", index: 8 };
        return { anim: "full", index: feedFrameAt("full", t) };
      case "home":
        return { anim: "fullWalk", index: a.moving || f.hop ? feedFrameAt("fullWalk", t) : 0 };
      case "bye":
        return { anim: "wantWait", index: t < FEED_MS.closeGoodbye - 120 ? 0 : 5 };
      default:
        return null;
    }
  }

  alpha(a: FeedPet): number {
    if (!this.host.still()) return 1;
    const f = this.fed.get(a.id);
    if (!f) return 1;
    return Math.max(0, Math.min(1, (this.clock - f.placedAt) / FADE_MS));
  }

  private image(key: string, grid: Grid, tint: Tint) {
    return this.host.sprite(key, grid, tint);
  }

  private effect(ctx: CanvasRenderingContext2D, id: FeedEffectId | "spark" | "star" | "dot", tint: Tint, x: number, y: number, scale: number, alpha: number): void {
    const grid = id === "spark" || id === "star" || id === "dot" ? EFFECTS[id] : FEED_EFFECTS[id];
    const img = this.image(`fx:${id}`, grid, tint);
    const base = ctx.globalAlpha;
    ctx.globalAlpha = base * Math.max(0, Math.min(1, alpha));
    ctx.drawImage(img, Math.round(x), Math.round(y), img.width * scale, img.height * scale);
    ctx.globalAlpha = base;
  }

  private bowlTint(): Tint {
    return { body: BOWL_TINT_BODY, ink: this.host.ink() };
  }

  /* Keeps everything drawn after this call out of the header; the caller restores the context. */
  guard(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    const r = this.host.avoid();
    if (!r) return;
    const { w, h } = this.host.view();
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.rect(r.left, r.top, r.width, r.height);
    ctx.clip("evenodd");
  }

  /* The bowl, under the Clawds. */
  paintBehind(ctx: CanvasRenderingContext2D): void {
    const b = this.bowl;
    if (!this.placed) return;
    this.guard(ctx);
    try {
      this.paintBowl(ctx);
    } finally {
      ctx.restore();
    }
  }

  private paintBowl(ctx: CanvasRenderingContext2D): void {
    const b = this.bowl;
    const still = this.host.still();
    const now = this.clock;
    const opened = now - b.openedAt;
    const closing = b.closedAt === null ? -1 : now - b.closedAt;
    let scale = 1;
    let alpha = 1;
    let rise = 0;
    let id: BowlId = "full";
    if (closing >= 0) {
      if (still) alpha = 1 - closing / FADE_MS;
      else if (closing < 60) scale = 1 + 0.06 * (closing / 60);
      else {
        const u = Math.min(1, (closing - 60) / 120);
        scale = 1.06 - 0.56 * u * u;
        alpha = 1 - u;
      }
      if (alpha <= 0) return;
    } else if (still) alpha = Math.min(1, opened / FADE_MS);
    else if (opened < FEED_MS.bowlPopIn) {
      id = opened < FEED_MS.bowlFill[0] ? "empty" : opened < FEED_MS.bowlFill[1] ? "low" : "full";
      if (opened < 160) {
        const u = 1 - (1 - opened / 160) ** 2;
        scale = 0.6 + 0.48 * u;
        alpha = u;
        rise = 6 * (1 - u);
      } else scale = 1.08 - 0.08 * ((opened - 160) / 100);
    }
    const squash = !still && now - b.landedAt < 100 ? 0.9 + 0.1 * ((now - b.landedAt) / 100) : 1;
    const dip = !still && now - b.dipAt < 80 ? 1 : 0;
    const lift = b.held ? 2 : 0;
    const clip = this.host.clip(b.ref);
    ctx.save();
    if (clip) {
      ctx.beginPath();
      ctx.rect(clip.left, 0, clip.right - clip.left, this.host.view().h);
      ctx.clip();
    }
    const tint = this.bowlTint();
    const img = this.image(`bowl:${id}`, BOWL[id], tint);
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.translate(Math.round(b.x), Math.round(b.y + dip - rise - lift));
    ctx.scale(scale, scale * squash);
    ctx.drawImage(img, -BOWL_PX_W / 2, -BOWL_PX_H, BOWL_PX_W, BOWL_PX_H);
    ctx.restore();
    if (closing >= 0) return;
    const left = b.x - BOWL_HALF;
    const top = b.y - BOWL_PX_H - lift;
    const spark = (gx: number, gy: number) => this.effect(ctx, "spark", tint, left + gx * FEED_SCALE, top + gy * FEED_SCALE, 1.8, 1);
    if (now - b.sparkAt < BOWL_GLINT_SHOWN_MS) {
      const heap = this.heap();
      this.effect(ctx, "spark", tint, heap.x - 2.7, heap.y - 8, 1.8, 1);
    }
    if (still) return;
    if (opened >= FEED_MS.bowlFill[1] && opened < FEED_MS.bowlFill[1] + BOWL_GLINT_SHOWN_MS) {
      const g = BOWL_GLINTS[0];
      if (g) spark(g[0], g[1]);
    } else if (opened >= FEED_MS.bowlPopIn) {
      const beat = Math.floor(opened / BOWL_GLINT_MS);
      if (opened - beat * BOWL_GLINT_MS < BOWL_GLINT_SHOWN_MS) {
        const g = BOWL_GLINTS[beat % BOWL_GLINTS.length];
        if (g) spark(g[0], g[1]);
      }
    }
    const puffs = [now - (b.openedAt + 160), now - b.puffAt].filter((t) => t >= 0 && t < PUFF_MS);
    for (const t of puffs) {
      const p = 1 - t / PUFF_MS;
      for (const dir of [-1, 1]) this.effect(ctx, "dot", tint, b.x + dir * (BOWL_HALF + (1 - p) * 10) - 1.8, b.y - 3.6 - (1 - p) * 5, 1.8, p);
    }
  }

  /* Pips and the token on its way into the mouth, drawn right after the Clawd. */
  paintOver(ctx: CanvasRenderingContext2D, a: FeedPet, x: number, y: number): void {
    const f = this.fed.get(a.id);
    if (!f) return;
    this.guard(ctx);
    try {
      this.paintPips(ctx, a, f, x, y);
    } finally {
      ctx.restore();
    }
  }

  private paintPips(ctx: CanvasRenderingContext2D, a: FeedPet, f: Fed, x: number, y: number): void {
    const s = a.scale;
    const t = this.clock - f.since;
    if (!this.host.still() && (f.phase === "catch" || (f.phase === "chomp" && t < SWALLOW_MS))) {
      const m = this.mouth(a);
      const u = f.phase === "catch" ? easeInOut(t / CATCH_MS) : 1;
      const from = f.from ?? m;
      const cx = from.x + (m.x - from.x) * u;
      const cy = from.y + (m.y - from.y) * u;
      const sc = FEED_SCALE + (s - FEED_SCALE) * u;
      const img = this.image("token:0", TOKEN[0] ?? [], this.bowlTint());
      ctx.drawImage(img, cx - (TOKEN_W / 2) * sc, cy - (TOKEN_H / 2) * sc, TOKEN_W * sc, TOKEN_H * sc);
    }
    if (this.host.still() && f.phase === "full" && t >= STILL_EAT_MS) this.effect(ctx, "heart", a.tint, x + 5 * s, Math.max(y - a.h - 2 * s, this.clear() + 1), s, 1);
    let alpha = 1;
    if (f.phase === "idle" || f.phase === "back") return;
    if (f.phase === "done" || !this.isOpen) {
      if (this.host.still() && f.phase === "done" && this.isOpen) alpha = 1;
      else alpha = 1 - (this.clock - f.fadeAt) / PIP_FADE_MS;
      if (alpha <= 0) return;
    }
    if (this.clock - f.flashAt < 240) {
      const u = (this.clock - f.flashAt) / 240;
      alpha *= 1 - 0.7 * (1 - Math.abs(2 * u - 1));
    }
    const width = (2 * TOKENS_TO_FULL + PIPS.gap * (TOKENS_TO_FULL - 1)) * s;
    let left = x - width / 2;
    let top = y - a.h - a.lift - PIPS.above * s;
    /* No room above (a Clawd right under the header): park the pips beside the head, on the side away from the bowl. */
    if (top < this.clear() + 1) {
      left = x - a.facing * (a.w / 2 + 3 * s) - (a.facing > 0 ? width : 0);
      top = Math.max(this.clear() + 1, y - a.h * 0.75 - a.lift);
    }
    for (let i = 0; i < TOKENS_TO_FULL; i += 1) {
      const on = i < f.eaten;
      const pop = !this.host.still() && on && i === f.eaten - 1 && this.clock - f.pipAt < 100 ? s : 0;
      this.effect(ctx, on ? "pipOn" : "pipOff", a.tint, left + i * (2 + PIPS.gap) * s, top - pop, s, alpha);
    }
  }

  private clear(): number {
    const r = this.host.avoid();
    return r ? r.top + r.height : -Infinity;
  }

  /* Loose tokens and particles, above everything. */
  paintFront(ctx: CanvasRenderingContext2D): void {
    this.guard(ctx);
    try {
      this.paintLoose(ctx);
    } finally {
      ctx.restore();
    }
  }

  private paintLoose(ctx: CanvasRenderingContext2D): void {
    for (const p of this.particles) {
      const age = (this.clock - p.at) / p.life;
      this.effect(ctx, p.effect, p.tint, p.x, p.y, p.scale, age > 0.7 ? (1 - age) / 0.3 : 1);
    }
    const still = this.host.still();
    const tint = this.bowlTint();
    const draw = (tok: Token, alpha: number, lift: number, speed: number) => {
      const index = still ? 0 : Math.floor((this.clock * speed) / TOKEN_SPIN_MS) % TOKEN.length;
      const img = this.image(`token:${index}`, TOKEN[index] ?? [], tint);
      const w = TOKEN_W * FEED_SCALE;
      const h = TOKEN_H * FEED_SCALE;
      const base = ctx.globalAlpha;
      ctx.globalAlpha = base * Math.max(0, Math.min(1, alpha));
      ctx.drawImage(img, Math.round(tok.x - w / 2), Math.round(tok.y - h / 2 - lift), w, h);
      ctx.globalAlpha = base;
    };
    for (const tok of this.tokens) draw(tok, tok.mode === "fade" ? 1 - (this.clock - tok.at) / FADE_MS : 1, 0, tok.mode === "fly" ? 2 : 1);
    if (this.held) draw(this.held, 1, still ? 0 : 4 * Math.min(1, (this.clock - this.held.at) / FEED_MS.tokenPluck), 1);
  }

  /* ---------- test hooks ---------- */

  report(ds: Record<string, string | undefined>): void {
    const b = this.bowl;
    const bowl = this.placed ? `${Math.round(b.x)},${Math.round(b.y - BOWL_PX_H + 6)},${Math.round(b.y - 5)},${b.held ? "held" : b.body ? "air" : "rest"}` : "";
    let fed = "";
    for (const f of this.fed.values()) {
      const a = this.pet(f.id);
      if (!a) continue;
      fed += `${fed ? ";" : ""}${f.id},${f.eaten},${f.phase},${Math.round(a.x)},${Math.round(a.y - a.h / 2 - a.lift)},${f.slot ?? "-"}`;
    }
    const token = this.held ? "held" : this.tokens.some((t) => t.mode === "fly") ? "fly" : "";
    const state = this.isOpen ? "open" : "closing";
    if (ds.feed !== state) ds.feed = state;
    if (ds.bowl !== bowl) ds.bowl = bowl;
    if (ds.fed !== fed) ds.fed = fed;
    if (ds.token !== token) ds.token = token;
  }
}
