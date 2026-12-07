import type { Pattern, Rng } from "./scheduler";
import type { AnimId } from "./sprites";
import type { DirectorState, PetState } from "./state";

export const MIN_HOLD_MS = 3000;
export const TRANSITION_MS = 450;

export type RestPose = "stand" | "tap" | "watch" | "yawn" | "sit" | "lean" | "ponder" | "scratch" | "tool" | "dizzy" | "slump" | "cheer" | "sleep" | "clipboard" | "conduct";

export type Emote = "dots" | "question" | "zzz" | "stars" | "spark" | "bang";

export type PoseRequest = "auto" | "sit" | "nap" | "peek" | "cheer" | "greet";

export interface Behaviour {
  rest: Partial<Record<RestPose, number>>;
  emotes: readonly Emote[];
  patterns: Partial<Record<Pattern, number>>;
  speed: number;
  dash: boolean;
  hide: number;
}

export const BEHAVIOUR: Record<PetState, Behaviour> = {
  waiting: {
    rest: { tap: 3, watch: 2, yawn: 1, sit: 2, lean: 1.5, ponder: 1 },
    emotes: ["dots"],
    patterns: { topWalk: 4, bottomPatrol: 2, cardSit: 1.5 },
    speed: 0.55,
    dash: false,
    hide: 0.08
  },
  working: {
    rest: { tool: 1 },
    emotes: ["bang"],
    patterns: { topWalk: 5, bottomPatrol: 2, climb: 0.7, neighbourWander: 0.4 },
    speed: 1.1,
    dash: true,
    hide: 0.15
  },
  thinking: {
    rest: { ponder: 3, scratch: 2 },
    emotes: ["dots", "question"],
    patterns: { topWalk: 4, bottomPatrol: 2, climb: 0.5 },
    speed: 0.6,
    dash: false,
    hide: 0.15
  },
  queued: {
    rest: { sit: 4, stand: 1 },
    emotes: [],
    patterns: { lineUp: 1 },
    speed: 0.4,
    dash: false,
    hide: 0
  },
  happy: {
    rest: { cheer: 1 },
    emotes: ["spark"],
    patterns: { celebrate: 6, cardSit: 1 },
    speed: 1.1,
    dash: false,
    hide: 0
  },
  calm: {
    rest: { sit: 3, stand: 1 },
    emotes: [],
    patterns: { cardSit: 5, topWalk: 1, bottomPatrol: 0.5 },
    speed: 0.5,
    dash: false,
    hide: 0.1
  },
  error: {
    rest: { dizzy: 2, slump: 2 },
    emotes: ["stars"],
    patterns: { topWalk: 2, bottomPatrol: 2, cardSit: 0.5, hide: 0.3 },
    speed: 0.4,
    dash: false,
    hide: 0.1
  },
  sleeping: {
    rest: { sleep: 1 },
    emotes: ["zzz"],
    patterns: { cornerNap: 6, hide: 2, cardSit: 1.5, neighbourWander: 0.3 },
    speed: 0.4,
    dash: false,
    hide: 0.5
  },
  idle: {
    rest: { stand: 3, sit: 1, yawn: 1 },
    emotes: [],
    patterns: { topWalk: 2, bottomPatrol: 2, neighbourWander: 3, climb: 2, cardSit: 2, edgePeek: 2, cockpitRun: 1.5, hide: 3, visitParent: 2, chase: 2 },
    speed: 0.8,
    dash: true,
    hide: 0.45
  }
};

export const DIRECTOR_REST: Record<DirectorState, Partial<Record<RestPose, number>>> = {
  conduct: { conduct: 1 },
  waiting: { tap: 3, watch: 2, clipboard: 1 },
  clipboard: { clipboard: 1 },
  error: { dizzy: 1 },
  idle: { stand: 3, yawn: 1 },
  sleeping: { sleep: 1 }
};

export const REST_EMOTE: Partial<Record<RestPose, Emote>> = { ponder: "dots", scratch: "question", sleep: "zzz", dizzy: "stars", slump: "stars", cheer: "spark" };

export const REST_ANIM: Record<RestPose, AnimId> = {
  stand: "idle",
  tap: "tapping",
  watch: "watch",
  yawn: "yawn",
  sit: "sit",
  lean: "lean",
  ponder: "thinking",
  scratch: "scratch",
  tool: "working",
  dizzy: "error",
  slump: "slump",
  cheer: "happy",
  sleep: "sleeping",
  clipboard: "working",
  conduct: "conduct"
};

const REQUESTED: Partial<Record<PoseRequest, RestPose>> = { sit: "sit", nap: "sleep", cheer: "cheer", peek: "stand", greet: "stand" };

function weighted(rng: Rng, weights: Partial<Record<RestPose, number>>): RestPose {
  const entries = Object.entries(weights) as Array<[RestPose, number]>;
  let total = 0;
  for (const [, w] of entries) total += w;
  let roll = rng() * total;
  for (const [pose, w] of entries) {
    roll -= w;
    if (roll < 0) return pose;
  }
  return entries[0]?.[0] ?? "stand";
}

export function pickRest(rng: Rng, state: PetState, request: PoseRequest = "auto", director: DirectorState | null = null): RestPose {
  const allowed = director ? DIRECTOR_REST[director] : BEHAVIOUR[state].rest;
  const wanted = REQUESTED[request];
  if (wanted && (allowed[wanted] ?? 0) > 0) return wanted;
  return weighted(rng, allowed);
}

export function emoteFor(state: PetState, rest: RestPose | null): Emote | null {
  if (!rest) return null;
  const emote = REST_EMOTE[rest];
  return emote && BEHAVIOUR[state].emotes.includes(emote) ? emote : null;
}

export function toolStartEmote(state: PetState): Emote | null {
  return state === "working" && BEHAVIOUR.working.emotes.includes("bang") ? "bang" : null;
}

export interface Held<T> {
  state: T;
  since: number;
}

const URGENT: ReadonlySet<string> = new Set(["happy", "error"]);

export function settle<T extends string>(held: Held<T>, next: T, now: number): Held<T> {
  if (next === held.state) return held;
  if (!URGENT.has(next) && now - held.since < MIN_HOLD_MS) return held;
  return { state: next, since: now };
}
