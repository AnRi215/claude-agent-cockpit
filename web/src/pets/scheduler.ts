import { BEHAVIOUR, MIN_HOLD_MS } from "./behaviour";
import type { PetMood } from "./state";

export type Pattern =
  | "topWalk"
  | "bottomPatrol"
  | "neighbourWander"
  | "climb"
  | "cardSit"
  | "edgePeek"
  | "cockpitRun"
  | "hide"
  | "cornerNap"
  | "visitParent"
  | "chase"
  | "celebrate"
  | "lineUp";

export const PATTERNS: readonly Pattern[] = [
  "topWalk",
  "bottomPatrol",
  "neighbourWander",
  "climb",
  "cardSit",
  "edgePeek",
  "cockpitRun",
  "hide",
  "cornerNap",
  "visitParent",
  "chase",
  "celebrate",
  "lineUp"
];

export type Rng = () => number;

export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export interface PlanContext {
  homeIsCard: boolean;
  hasNeighbour: boolean;
  hasCard: boolean;
  hasParent: boolean;
  hasOther: boolean;
  director?: boolean;
}

type Weights = Record<Pattern, number>;

const ON_CARD: ReadonlySet<Pattern> = new Set<Pattern>(["cardSit", "hide"]);
const FALLBACKS: readonly Pattern[] = ["topWalk", "lineUp", "celebrate", "cornerNap", "hide"];

export const DIRECTOR_PATTERNS: { awake: Partial<Record<Pattern, number>>; asleep: Partial<Record<Pattern, number>> } = {
  awake: { topWalk: 8, neighbourWander: 1, bottomPatrol: 0.5 },
  asleep: { cornerNap: 6, hide: 1 }
};

export function patternWeights(mood: Pick<PetMood, "state" | "intensity">, ctx: PlanContext): Weights {
  const table = ctx.director ? (mood.state === "sleeping" ? DIRECTOR_PATTERNS.asleep : DIRECTOR_PATTERNS.awake) : BEHAVIOUR[mood.state].patterns;
  const w = {} as Weights;
  for (const p of PATTERNS) w[p] = table[p] ?? 0;
  const busy = Math.max(0, Math.min(1, mood.intensity));
  w.hide *= 1 - 0.6 * busy;
  w.topWalk *= 1 + 0.5 * busy;
  if (!ctx.hasNeighbour) w.neighbourWander = 0;
  if (!ctx.hasCard) w.cardSit = 0;
  if (!ctx.hasParent) w.visitParent = 0;
  if (!ctx.hasOther) w.chase = 0;
  if (ctx.homeIsCard) for (const p of PATTERNS) if (!ON_CARD.has(p)) w[p] = 0;
  return w;
}

export function pickPattern(rng: Rng, mood: Pick<PetMood, "state" | "intensity">, ctx: PlanContext): Pattern {
  const w = patternWeights(mood, ctx);
  let total = 0;
  for (const p of PATTERNS) total += w[p];
  if (total <= 0) {
    if (ctx.homeIsCard) return "cardSit";
    const table = BEHAVIOUR[mood.state].patterns;
    return FALLBACKS.find((p) => (table[p] ?? 0) > 0) ?? "hide";
  }
  let roll = rng() * total;
  for (const p of PATTERNS) {
    roll -= w[p];
    if (roll < 0 && w[p] > 0) return p;
  }
  return PATTERNS.find((p) => w[p] > 0) ?? "hide";
}

export interface Pace {
  speed: number;
  frameMs: number;
  rest: number;
}

export function paceFor(mood: Pick<PetMood, "state" | "intensity">): Pace {
  const busy = Math.max(0, Math.min(1, mood.intensity));
  return {
    speed: BEHAVIOUR[mood.state].speed * (0.8 + 0.8 * busy),
    frameMs: Math.round(300 - 180 * busy),
    rest: 1.5 - busy
  };
}

export function hiddenGapMs(rng: Rng, mood: Pick<PetMood, "state" | "intensity">): number {
  const busy = Math.max(0, Math.min(1, mood.intensity));
  const chance = BEHAVIOUR[mood.state].hide * (1 - 0.6 * busy);
  if (rng() >= chance) return 0;
  return Math.round((3000 + rng() * 14000) * (1.4 - busy));
}

export type Side = "top" | "left" | "right";

export interface Anchor {
  ref: string;
  fx: number;
  fy: number;
  dx?: number;
  dy?: number;
  xRef?: string;
  side?: Side;
}

export type Gait = "walk" | "run" | "climb" | "dash";

export type Pose = "auto" | "sit" | "nap" | "peek" | "cheer" | "greet";

export type Step =
  | { kind: "appear"; at: Anchor; depth: number }
  | { kind: "vanish" }
  | { kind: "move"; to: Anchor; gait: Gait }
  | { kind: "jump"; to: Anchor; height: number; ms: number }
  | { kind: "stay"; ms: number; pose: Pose }
  | { kind: "pause"; ms: number }
  | { kind: "hidden"; ms: number }
  | { kind: "follow"; target: string; ms: number };

export interface PlanRefs {
  home: string;
  homeInset: number;
  neighbour?: string;
  card?: string;
  parent?: string;
  other?: string;
  director?: boolean;
}

export const SCREEN = "screen";

function span(rng: Rng, lo: number, hi: number): number {
  return lo + rng() * (hi - lo);
}

export function buildPlan(pattern: Pattern, rng: Rng, mood: Pick<PetMood, "state" | "intensity">, refs: PlanRefs): Step[] {
  const rest = paceFor(mood).rest;
  const brisk: Gait = mood.state === "working" && BEHAVIOUR.working.dash && !refs.director ? "dash" : "walk";
  const top = (fx: number, ref: string = refs.home): Anchor => ({ ref, fx, fy: 0, dy: refs.homeInset, side: "top" });
  const bottom = (fx: number): Anchor => ({ ref: refs.home, fx, fy: 1, dy: -1, side: "top" });
  const stay = (lo: number, hi: number, pose: Pose = "auto"): Step => ({ kind: "stay", ms: Math.max(MIN_HOLD_MS, Math.round(span(rng, lo, hi) * rest)), pose });
  const pause = (): Step => ({ kind: "pause", ms: Math.round(span(rng, 350, 800)) });
  const walk = (to: Anchor, gait: Gait = "walk"): Step => ({ kind: "move", to, gait });
  const appear = (at: Anchor, depth = 0): Step => ({ kind: "appear", at, depth });
  switch (pattern) {
    case "topWalk": {
      const a = span(rng, 0.42, 0.9);
      const b = span(rng, 0.42, 0.9);
      const c = span(rng, 0.42, 0.9);
      return [appear(top(a)), stay(3000, 5000), walk(top(b), brisk), stay(3500, 7000), walk(top(c), brisk), stay(3000, 6000)];
    }
    case "bottomPatrol": {
      const from = rng() < 0.5 ? 0.3 : 0.92;
      const to = from < 0.5 ? 0.92 : 0.3;
      return [appear(bottom(from)), pause(), walk(bottom(to), brisk), stay(3000, 5000), walk(bottom(span(rng, 0.4, 0.8)), brisk), stay(3000, 6000), walk(bottom(from), brisk)];
    }
    case "neighbourWander": {
      const there = refs.neighbour ?? refs.home;
      return [appear(top(span(rng, 0.5, 0.8))), pause(), walk(top(span(rng, 0.45, 0.85), there)), stay(3000, 6000), walk(top(span(rng, 0.45, 0.85), there)), stay(3000, 5000), walk(top(span(rng, 0.5, 0.8)))];
    }
    case "climb": {
      const left = rng() < 0.5;
      const fx = left ? 0 : 1;
      const side: Side = left ? "left" : "right";
      const landing = left ? 0.08 : 0.92;
      return [
        appear({ ref: refs.home, fx, fy: span(rng, 0.7, 0.95), side }),
        pause(),
        { kind: "move", to: { ref: refs.home, fx, fy: span(rng, 0.3, 0.5), side }, gait: "climb" },
        pause(),
        { kind: "move", to: { ref: refs.home, fx, fy: 0, dy: refs.homeInset + 22, side }, gait: "climb" },
        { kind: "jump", to: top(landing), height: 12, ms: 420 },
        walk(top(span(rng, 0.45, 0.8))),
        stay(3000, 5000)
      ];
    }
    case "cardSit": {
      const card = refs.card ?? refs.home;
      const seat: Anchor = { ref: card, fx: span(rng, 0.35, 0.8), fy: 0, side: "top" };
      if (card === refs.home) return [appear(seat), stay(9000, 20000, "sit")];
      return [appear(bottom(span(rng, 0.3, 0.8))), pause(), { kind: "jump", to: seat, height: 26, ms: 620 }, stay(9000, 20000, "sit")];
    }
    case "edgePeek": {
      const roll = rng();
      const at: Anchor =
        roll < 0.34
          ? { ref: SCREEN, fx: 0, fy: span(rng, 0.3, 0.75), side: "left" }
          : roll < 0.67
            ? { ref: SCREEN, fx: 1, fy: span(rng, 0.3, 0.75), side: "right" }
            : { ref: SCREEN, fx: span(rng, 0.2, 0.9), fy: 1, side: "top" };
      return [{ kind: "vanish" }, { kind: "hidden", ms: Math.round(span(rng, 400, 1500)) }, appear(at, 0.42), stay(3000, 5500, "peek"), { kind: "vanish" }, { kind: "hidden", ms: Math.round(span(rng, 1500, 5000)) }];
    }
    case "cockpitRun": {
      const ltr = rng() < 0.5;
      const start: Anchor = { ...top(0), xRef: SCREEN, fx: ltr ? 0 : 1, dx: ltr ? -28 : 28 };
      const end: Anchor = { ...top(0), xRef: SCREEN, fx: ltr ? 1 : 0, dx: ltr ? 28 : -28 };
      return [{ kind: "vanish" }, appear(start), { kind: "move", to: end, gait: "run" }, { kind: "hidden", ms: Math.round(span(rng, 800, 3000)) }];
    }
    case "hide":
      return [{ kind: "vanish" }, { kind: "hidden", ms: Math.round(span(rng, 6000, 22000) * rest) }];
    case "cornerNap":
      return [appear(bottom(rng() < 0.5 ? span(rng, 0.84, 0.94) : span(rng, 0.28, 0.4))), stay(12000, 30000, "nap")];
    case "visitParent": {
      const parent = refs.parent ?? refs.home;
      const beside: Anchor = parent.startsWith("pet:") ? { ref: parent, fx: 0, fy: 0, dx: rng() < 0.5 ? -44 : 44, side: "top" } : top(span(rng, 0.55, 0.85), parent);
      return [appear(top(span(rng, 0.45, 0.8))), pause(), walk(beside), stay(3000, 6000, "greet"), walk(top(span(rng, 0.45, 0.8))), stay(3000, 4000)];
    }
    case "chase": {
      const target = refs.other ?? "";
      return [appear(top(span(rng, 0.45, 0.8))), pause(), { kind: "follow", target, ms: Math.round(span(rng, 3500, 6500)) }, stay(3000, 4000), walk(top(span(rng, 0.45, 0.8)))];
    }
    case "celebrate": {
      const spot = top(span(rng, 0.45, 0.8));
      return [appear(spot), { kind: "jump", to: spot, height: 18, ms: 460 }, stay(3000, 4500, "cheer")];
    }
    case "lineUp":
      return [appear(top(span(rng, 0.42, 0.5))), stay(8000, 16000, "sit")];
  }
}

export function contextFor(refs: PlanRefs): PlanContext {
  return {
    homeIsCard: refs.home.startsWith("card:"),
    hasNeighbour: refs.neighbour !== undefined,
    hasCard: refs.card !== undefined,
    hasParent: refs.parent !== undefined,
    hasOther: refs.other !== undefined,
    director: refs.director === true
  };
}

export interface Planned {
  pattern: Pattern;
  steps: Step[];
}

export function nextPlan(rng: Rng, mood: Pick<PetMood, "state" | "intensity">, refs: PlanRefs, forced?: Pattern, gaps = true): Planned {
  const pattern = forced ?? pickPattern(rng, mood, contextFor(refs));
  const rolled = forced || !gaps ? 0 : hiddenGapMs(rng, mood);
  const gap = refs.director && mood.state !== "sleeping" && rolled > 0 && rng() < 0.8 ? 0 : rolled;
  const lead: Step[] = gap > 0 ? [{ kind: "vanish" }, { kind: "hidden", ms: gap }] : [];
  return { pattern, steps: [...lead, ...buildPlan(pattern, rng, mood, refs)] };
}
