import { describe, expect, it } from "vitest";
import { PALETTES } from "../../web/src/theme";
import { BEHAVIOUR, DIRECTOR_REST, MIN_HOLD_MS, REST_ANIM, REST_EMOTE, emoteFor, pickRest, settle, toolStartEmote, type Emote, type PoseRequest, type RestPose } from "../../web/src/pets/behaviour";
import { MASTER_SCALE, MAX_PETS, PET_SCALE } from "../../web/src/pets/engine";
import { CATCH_SPEED, DROP_HOP, FLOOR, SWING_MAX, THROW_MAX, carry, clipLedge, dropBody, flyUntilCaught, hitTest, parseTranslate, sameBox, stepFlight, stepSwing, throwVelocity, type Box, type Ledge, type Swing } from "../../web/src/pets/physics";
import { DIRECTOR_PATTERNS, PATTERNS, buildPlan, contextFor, hashSeed, hiddenGapMs, mulberry32, nextPlan, paceFor, patternWeights, pickPattern, type Pattern, type PlanRefs } from "../../web/src/pets/scheduler";
import { ANIM_IDS, ANIM_SPEC, ARM_ROW, BODY_BOTTOM, BODY_LEFT, BODY_RIGHT, BODY_TOP, EFFECTS, EYE_DARK, PALETTE_CHARS, PET_FRAMES, POSES, PROPS, SPRITE_H, SPRITE_W, colorsFor, composeFrame, contrast, eyeFor, mixHex } from "../../web/src/pets/sprites";
import { CALM_MS, HAPPY_MS, SLEEP_AFTER_MS, directorEvents, directorMoodFor, directorPetState, intensityFor, linesPerMinute, petIdsFor, petMoodFor, strongestEvent, toolKindFor, type DirectorState, type PetAgent, type PetState } from "../../web/src/pets/state";

const NOW = 1_000_000_000;

function agent(over: Partial<PetAgent> = {}): PetAgent {
  return { status: "running", failed: false, lastActivityAt: NOW - 1000, startedAt: NOW - 60_000, lines: [], ...over };
}

function line(kind: "text" | "tool" | "result", ago: number, tool?: string) {
  return { kind, ts: NOW - ago, tool };
}

const STATES: PetState[] = ["idle", "thinking", "working", "waiting", "queued", "error", "happy", "calm", "sleeping"];
const REQUESTS: PoseRequest[] = ["auto", "sit", "nap", "peek", "cheer", "greet"];
const REFS: PlanRefs = { home: "tile:a", homeInset: 9, neighbour: "tile:b", card: "card:c", parent: "pet:b", other: "b" };

describe("pet state mapping", () => {
  it("maps tool names to prop kinds", () => {
    expect(toolKindFor("Bash")).toBe("bash");
    expect(toolKindFor("Edit")).toBe("edit");
    expect(toolKindFor("Write")).toBe("edit");
    expect(toolKindFor("Read")).toBe("read");
    expect(toolKindFor("Grep")).toBe("read");
    expect(toolKindFor("WebFetch")).toBe("web");
    expect(toolKindFor("mcp__claude-in-chrome__navigate")).toBe("web");
    expect(toolKindFor("Agent")).toBe("agent");
    expect(toolKindFor("Frobnicate")).toBe("other");
    expect(toolKindFor(undefined)).toBe("other");
  });

  it("running with a current tool is working with that tool", () => {
    const mood = petMoodFor(agent({ currentAction: "Bash: npm test", lines: [line("text", 9000), line("tool", 2000, "Bash")] }), NOW);
    expect(mood).toMatchObject({ state: "working", tool: "bash" });
    expect(petMoodFor(agent({ lines: [line("tool", 3000, "Read"), line("result", 2000)] }), NOW)).toMatchObject({ state: "working", tool: "read" });
  });

  it("recent text after the last tool is thinking, stale text is not", () => {
    expect(petMoodFor(agent({ currentAction: "Edit a.ts", lines: [line("tool", 5000, "Edit"), line("result", 4000), line("text", 1500)] }), NOW).state).toBe("thinking");
    expect(petMoodFor(agent({ currentAction: "Edit a.ts", lines: [line("tool", 40_000, "Edit"), line("text", 30_000)] }), NOW)).toMatchObject({ state: "working", tool: "edit" });
  });

  it("maps every status: waiting waits, queued queues, failed is dizzy, done celebrates once, calms down, then sleeps", () => {
    expect(petMoodFor(agent(), NOW).state).toBe("idle");
    expect(petMoodFor(agent({ status: "waiting" }), NOW).state).toBe("waiting");
    expect(petMoodFor(agent({ status: "queued", lastActivityAt: NOW - SLEEP_AFTER_MS * 4 }), NOW).state).toBe("queued");
    expect(petMoodFor(agent({ status: "failed", failed: true }), NOW).state).toBe("error");
    expect(petMoodFor(agent({ status: "done", failed: true }), NOW).state).toBe("error");
    expect(petMoodFor(agent({ status: "done", endedAt: NOW - 2000 }), NOW).state).toBe("happy");
    expect(petMoodFor(agent({ status: "done", endedAt: NOW - HAPPY_MS - 1 }), NOW).state).toBe("calm");
    expect(petMoodFor(agent({ status: "done", endedAt: NOW - CALM_MS - 1 }), NOW).state).toBe("sleeping");
    expect(petMoodFor(agent({ lastActivityAt: NOW - SLEEP_AFTER_MS - 1, currentAction: "Bash: sleep 600" }), NOW)).toMatchObject({ state: "sleeping", intensity: 0 });
    expect(petMoodFor(agent({ status: "unknown", lastActivityAt: NOW - SLEEP_AFTER_MS * 3 }), NOW).state).toBe("sleeping");
  });

  it("derives intensity from lines per minute", () => {
    const lines = [line("text", 90_000), ...Array.from({ length: 20 }, (_, i) => line("tool", 50_000 - i * 1000, "Read"))];
    expect(linesPerMinute(lines, NOW)).toBe(20);
    expect(intensityFor(20)).toBeCloseTo(0.5);
    expect(intensityFor(400)).toBe(1);
    const busy = petMoodFor(agent({ lines }), NOW);
    expect(paceFor(busy).speed).toBeGreaterThan(paceFor({ state: busy.state, intensity: 0 }).speed);
    expect(paceFor(busy).frameMs).toBeLessThan(paceFor({ state: busy.state, intensity: 0 }).frameMs);
  });
});

describe("status behaviour table", () => {
  const FORBIDDEN_EMOTES: Record<PetState, Emote[]> = {
    waiting: ["bang", "spark", "stars", "zzz", "question"],
    working: ["dots", "question", "zzz", "stars", "spark"],
    thinking: ["bang", "spark", "stars", "zzz"],
    queued: ["bang", "spark", "stars", "zzz", "dots", "question"],
    happy: ["bang", "stars", "zzz", "dots", "question"],
    calm: ["bang", "spark", "stars", "zzz", "dots", "question"],
    error: ["bang", "spark", "zzz", "dots", "question"],
    sleeping: ["bang", "spark", "stars", "dots", "question"],
    idle: ["bang", "spark", "stars", "zzz", "dots", "question"]
  };
  const FORBIDDEN_PATTERNS: Record<PetState, Pattern[]> = {
    waiting: ["cockpitRun", "chase", "celebrate", "edgePeek", "hide"],
    working: ["celebrate", "cornerNap", "lineUp", "cardSit"],
    thinking: ["celebrate", "cockpitRun", "chase", "cornerNap"],
    queued: PATTERNS.filter((p) => p !== "lineUp"),
    happy: PATTERNS.filter((p) => p !== "celebrate" && p !== "cardSit"),
    calm: ["celebrate", "cockpitRun", "chase", "climb"],
    error: ["celebrate", "cockpitRun", "chase", "climb", "visitParent"],
    sleeping: ["celebrate", "cockpitRun", "chase", "topWalk", "climb"],
    idle: ["celebrate", "lineUp"]
  };
  const FORBIDDEN_REST: Record<PetState, RestPose[]> = {
    waiting: ["cheer", "tool", "dizzy", "slump", "sleep", "conduct"],
    working: ["tap", "watch", "yawn", "sit", "cheer", "sleep", "dizzy"],
    thinking: ["cheer", "sleep", "dizzy", "tool", "tap"],
    queued: ["cheer", "tool", "dizzy", "sleep", "scratch"],
    happy: ["dizzy", "slump", "sleep", "tap", "tool"],
    calm: ["cheer", "dizzy", "tool", "sleep"],
    error: ["cheer", "tool", "sit", "stand", "sleep"],
    sleeping: ["cheer", "tool", "stand", "tap", "dizzy"],
    idle: ["cheer", "tool", "dizzy", "sleep", "tap"]
  };

  it("covers every status with poses, patterns and consistent emotes", () => {
    for (const state of STATES) {
      const b = BEHAVIOUR[state];
      expect(Object.keys(b.rest).length, state).toBeGreaterThan(0);
      expect(Object.keys(b.patterns).length, state).toBeGreaterThan(0);
      for (const rest of Object.keys(b.rest) as RestPose[]) {
        expect(REST_ANIM[rest], rest).toBeDefined();
        const emote = REST_EMOTE[rest];
        if (emote) expect(b.emotes, `${state} ${rest}`).toContain(emote);
      }
    }
    expect(BEHAVIOUR.waiting.emotes).toEqual(["dots"]);
    expect(Object.values(REST_ANIM)).not.toContain("waving");
  });

  for (const state of STATES) {
    it(`${state}: 1000 seeded picks never select a forbidden pose, emote or pattern`, () => {
      const rng = mulberry32(hashSeed(state));
      const allowedRest = new Set(Object.keys(BEHAVIOUR[state].rest));
      const allowedPatterns = new Set(Object.keys(BEHAVIOUR[state].patterns));
      const contexts = [contextFor(REFS), contextFor({ home: "tile:a", homeInset: 9 }), contextFor({ home: "tile:a", homeInset: 9, card: "card:x", neighbour: "tile:b" })];
      for (let i = 0; i < 1000; i += 1) {
        const rest = pickRest(rng, state, REQUESTS[i % REQUESTS.length]);
        expect(allowedRest.has(rest), `${state} rest ${rest}`).toBe(true);
        expect(FORBIDDEN_REST[state]).not.toContain(rest);
        const emote = emoteFor(state, rest);
        if (emote) {
          expect(BEHAVIOUR[state].emotes).toContain(emote);
          expect(FORBIDDEN_EMOTES[state]).not.toContain(emote);
        }
        const pattern = pickPattern(rng, { state, intensity: (i % 5) / 4 }, contexts[i % contexts.length] ?? contextFor(REFS));
        expect(allowedPatterns.has(pattern), `${state} pattern ${pattern}`).toBe(true);
        expect(FORBIDDEN_PATTERNS[state]).not.toContain(pattern);
        const plan = nextPlan(rng, { state, intensity: (i % 5) / 4 }, REFS);
        expect(allowedPatterns.has(plan.pattern)).toBe(true);
        if (!BEHAVIOUR[state].dash) {
          for (const step of plan.steps) {
            expect(step.kind).not.toBe("follow");
            if (step.kind === "move") expect(["walk", "climb"], `${state} ${plan.pattern}`).toContain(step.gait);
          }
        }
      }
    });
  }

  it("the exclamation mark appears only when a tool call starts while working; waving is never a status reaction", () => {
    for (const state of STATES) expect(toolStartEmote(state)).toBe(state === "working" ? "bang" : null);
    for (const state of STATES) for (const rest of Object.keys(REST_ANIM) as RestPose[]) expect(emoteFor(state, rest)).not.toBe("bang");
    expect(emoteFor("waiting", "ponder")).toBe("dots");
    expect(emoteFor("waiting", "tap")).toBeNull();
    expect(emoteFor("idle", null)).toBeNull();
  });

  it("working dashes with its tool, waiting only strolls, done celebrates with exactly one jump", () => {
    const rng = mulberry32(4);
    expect(buildPlan("topWalk", rng, { state: "working", intensity: 0.5 }, REFS).some((s) => s.kind === "move" && s.gait === "dash")).toBe(true);
    expect(buildPlan("topWalk", rng, { state: "waiting", intensity: 0.5 }, REFS).every((s) => s.kind !== "move" || s.gait === "walk")).toBe(true);
    expect(paceFor({ state: "waiting", intensity: 0 }).speed).toBeLessThan(paceFor({ state: "working", intensity: 0 }).speed);
    const party = nextPlan(rng, { state: "happy", intensity: 0 }, REFS, "celebrate");
    expect(party.steps.filter((s) => s.kind === "jump")).toHaveLength(1);
    expect(party.steps[0]?.kind).toBe("appear");
    expect(pickRest(rng, "queued", "sit")).toBe("sit");
    expect(pickRest(rng, "sleeping", "sit")).toBe("sleep");
    expect(pickRest(rng, "error", "cheer")).not.toBe("cheer");
  });

  it("holds every pose for at least the minimum hold time", () => {
    expect(MIN_HOLD_MS).toBeGreaterThanOrEqual(3000);
    const rng = mulberry32(8);
    for (const state of STATES) {
      for (const pattern of PATTERNS) {
        for (const intensity of [0, 0.5, 1]) {
          for (const step of buildPlan(pattern, rng, { state, intensity }, REFS)) if (step.kind === "stay") expect(step.ms, `${state} ${pattern}`).toBeGreaterThanOrEqual(MIN_HOLD_MS);
        }
      }
    }
  });

  it("a status change only takes effect after the minimum hold, except finishing and failing", () => {
    const held = { state: "working" as PetState, since: 10_000 };
    expect(settle(held, "thinking", 10_000 + MIN_HOLD_MS - 1)).toBe(held);
    expect(settle(held, "working", 99_000)).toBe(held);
    expect(settle(held, "thinking", 10_000 + MIN_HOLD_MS)).toEqual({ state: "thinking", since: 10_000 + MIN_HOLD_MS });
    expect(settle(held, "happy", 10_001)).toEqual({ state: "happy", since: 10_001 });
    expect(settle(held, "error", 10_001).state).toBe("error");
    let current = { state: "working" as PetState, since: 0 };
    let switches = 0;
    for (let t = 0; t <= 30_000; t += 400) {
      const next = settle(current, t % 800 === 0 ? "thinking" : "working", t);
      if (next !== current) switches += 1;
      current = next;
    }
    expect(switches).toBeLessThanOrEqual(30_000 / MIN_HOLD_MS);
  });
});

describe("pet pattern scheduler", () => {
  it("has thirteen movement patterns", () => {
    expect(new Set(PATTERNS).size).toBe(13);
  });

  it("seeded rng is deterministic and uniform enough", () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const seq = Array.from({ length: 2000 }, () => a());
    expect(Array.from({ length: 2000 }, () => b())).toEqual(seq);
    expect(Math.min(...seq)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...seq)).toBeLessThan(1);
    const mean = seq.reduce((s, v) => s + v, 0) / seq.length;
    expect(mean).toBeGreaterThan(0.45);
    expect(mean).toBeLessThan(0.55);
    expect(hashSeed("agent-1")).not.toBe(hashSeed("agent-2"));
  });

  it("produces the same plan sequence for the same seed", () => {
    const run = (seed: number) => {
      const rng = mulberry32(seed);
      return Array.from({ length: 40 }, (_, i) => nextPlan(rng, { state: STATES[i % STATES.length] ?? "idle", intensity: (i % 5) / 4 }, REFS));
    };
    expect(run(7)).toEqual(run(7));
    expect(run(7).map((p) => p.pattern)).not.toEqual(run(8).map((p) => p.pattern));
  });

  it("every pattern is reachable from some status", () => {
    const rng = mulberry32(1);
    const seen = new Set<Pattern>();
    for (const state of STATES) for (let i = 0; i < 1500; i += 1) seen.add(pickPattern(rng, { state, intensity: 0.3 }, contextFor(REFS)));
    expect([...seen].sort()).toEqual([...PATTERNS].sort());
  });

  it("never picks a pattern whose target is missing", () => {
    const alone = contextFor({ home: "tile:a", homeInset: 9 });
    const rng = mulberry32(5);
    for (const state of STATES) {
      for (let i = 0; i < 400; i += 1) expect(["neighbourWander", "cardSit", "visitParent", "chase"]).not.toContain(pickPattern(rng, { state, intensity: 0.5 }, alone));
    }
    const onCard = contextFor({ home: "card:a", homeInset: 0, card: "card:a" });
    for (const state of ["calm", "sleeping", "error", "happy"] as const) for (let i = 0; i < 200; i += 1) expect(["cardSit", "hide"]).toContain(pickPattern(rng, { state, intensity: 0 }, onCard));
    expect(patternWeights({ state: "idle", intensity: 1 }, contextFor(REFS)).hide).toBeLessThan(patternWeights({ state: "idle", intensity: 0 }, contextFor(REFS)).hide);
  });

  it("builds a non-empty, well-formed plan for every pattern", () => {
    const rng = mulberry32(3);
    for (const pattern of PATTERNS) {
      for (const state of STATES) {
        const steps = buildPlan(pattern, rng, { state, intensity: 0.4 }, REFS);
        expect(steps.length).toBeGreaterThan(0);
        for (const step of steps) {
          if (step.kind === "stay" || step.kind === "hidden" || step.kind === "pause") expect(step.ms).toBeGreaterThan(0);
          if (step.kind === "move" || step.kind === "jump") expect(step.to.ref.length).toBeGreaterThan(0);
        }
      }
    }
    expect(buildPlan("hide", rng, { state: "idle", intensity: 0 }, REFS).map((s) => s.kind)).toEqual(["vanish", "hidden"]);
    expect(buildPlan("chase", rng, { state: "idle", intensity: 0 }, REFS).some((s) => s.kind === "follow" && s.target === "b")).toBe(true);
    expect(buildPlan("climb", rng, { state: "idle", intensity: 0 }, REFS).some((s) => s.kind === "move" && s.gait === "climb")).toBe(true);
    expect(buildPlan("cockpitRun", rng, { state: "idle", intensity: 0 }, REFS).some((s) => s.kind === "move" && s.gait === "run" && s.to.xRef === "screen")).toBe(true);
  });

  it("gives idle pets hidden phases, fewer when busy, none while queued or celebrating", () => {
    const gaps = (state: PetState, intensity: number) => {
      const rng = mulberry32(11);
      let hidden = 0;
      for (let i = 0; i < 1000; i += 1) if (hiddenGapMs(rng, { state, intensity }) > 0) hidden += 1;
      return hidden;
    };
    expect(gaps("idle", 0)).toBeGreaterThan(300);
    expect(gaps("idle", 1)).toBeLessThan(gaps("idle", 0));
    expect(gaps("waiting", 0)).toBeLessThan(150);
    expect(gaps("queued", 0)).toBe(0);
    expect(gaps("happy", 0)).toBe(0);
  });
});

describe("pet sprite data", () => {
  const allowed = new Set(PALETTE_CHARS.split(""));
  const check = (grid: readonly string[], width: number, height: number) => {
    expect(grid).toHaveLength(height);
    for (const row of grid) {
      expect(row).toHaveLength(width);
      for (const ch of row) expect(allowed.has(ch), `char ${ch}`).toBe(true);
    }
  };

  it("every frame of every state has the same size and palette characters only", () => {
    let frames = 0;
    for (const anim of ANIM_IDS) {
      const list = PET_FRAMES[anim];
      expect(list.length).toBeGreaterThan(0);
      expect(list).toHaveLength(ANIM_SPEC[anim].length);
      for (const grid of list) {
        check(grid, SPRITE_W, SPRITE_H);
        frames += 1;
      }
    }
    expect(frames).toBeGreaterThanOrEqual(ANIM_IDS.length * 2);
  });

  it("every pet is Clawd: wide block body, two eyes near the top, two stub arms, four legs", () => {
    const grid = composeFrame("stand", "open");
    const body = grid.slice(BODY_TOP, BODY_BOTTOM + 1);
    expect(body.join("")).toMatch(/^[.kbde]+$/);
    expect(body.join("").split("e").length - 1).toBe(4);
    expect(grid.findIndex((r) => r.includes("e"))).toBeLessThan((BODY_TOP + BODY_BOTTOM) / 2);
    expect(grid[SPRITE_H - 1]?.match(/d+/g)).toHaveLength(4);
    expect(grid.slice(BODY_BOTTOM + 1).join("")).toMatch(/^[.d]+$/);
    const armRow = grid[ARM_ROW + 1] ?? "";
    expect(armRow.startsWith("kbbb")).toBe(true);
    expect(armRow.endsWith("bbbk")).toBe(true);
    expect(BODY_RIGHT - BODY_LEFT + 1).toBeGreaterThan(BODY_BOTTOM - BODY_TOP + 1);
    for (const row of grid) expect(row).toBe([...row].reverse().join(""));
    for (const anim of ANIM_IDS) for (const frame of PET_FRAMES[anim]) expect(frame.join(""), anim).toMatch(/^[.kbde]+$/);
  });

  it("the body keeps the bright label colour in both themes with derived shades and readable eyes", () => {
    const coat = PALETTES.dark;
    for (const theme of ["dark", "light"] as const) {
      const p = PALETTES[theme];
      for (const body of [coat.accent, coat.a1, coat.a2, coat.a3, coat.a4, coat.a5, coat.a6, coat.a7, coat.a8]) {
        const c = colorsFor({ body, ink: p.text });
        expect(c.b).toBe(body);
        expect(c.k).not.toBe(body);
        expect(c.d).not.toBe(body);
        expect(contrast(c.e ?? "", body), `${theme} ${body} eyes`).toBeGreaterThanOrEqual(3);
        expect(Math.max(contrast(body, p.bg), contrast(c.k ?? "", p.bg)), `${theme} ${body} on bg`).toBeGreaterThanOrEqual(3);
      }
    }
    expect(eyeFor(PALETTES.dark.a4)).toBe(EYE_DARK);
    expect(mixHex("#000000", "#ffffff", 0.5)).toBe("#808080");
    for (const ch of PALETTE_CHARS) if (ch !== ".") expect(colorsFor({ body: "#7aa9ff", ink: "#f0eee6" })[ch], ch).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("legs alternate when walking, eyes close when sleeping and cross when dizzy, an arm lifts when waving", () => {
    const [a, b] = PET_FRAMES.walk;
    expect(a?.[SPRITE_H - 1]).not.toBe(b?.[SPRITE_H - 1]);
    expect(a?.[SPRITE_H - 1]?.match(/d+/g)).toHaveLength(2);
    expect(PET_FRAMES.sleeping[0]?.join("\n").match(/eee/g)).toHaveLength(2);
    expect(composeFrame("stand", "dizzyA").join("").split("e").length - 1).toBe(10);
    const wave = composeFrame("armHigh", "open");
    expect(wave[ARM_ROW - 1]?.endsWith("bbbk")).toBe(true);
    const idle = PET_FRAMES.idle[0]?.join("\n");
    for (const anim of ["working", "waving", "error", "happy", "sleeping", "conduct", "tapping", "applaud", "watch", "lean", "scratch", "slump"] as const) expect(PET_FRAMES[anim][0]?.join("\n"), anim).not.toBe(idle);
    expect(PET_FRAMES.yawn[1]?.join("\n")).not.toBe(idle);
  });

  it("master gestures: baton arm moves, arms cross while tapping a foot, both arms rise to applaud, bow dips", () => {
    expect(new Set(ANIM_SPEC.conduct.map(([pose]) => POSES[pose].armRight)).size).toBeGreaterThanOrEqual(3);
    for (const [pose] of ANIM_SPEC.tapping) expect(POSES[pose].armRight).toBeNull();
    expect(PET_FRAMES.tapping[0]?.[SPRITE_H - 1]).not.toBe(PET_FRAMES.tapping[1]?.[SPRITE_H - 1]);
    for (const [pose] of ANIM_SPEC.applaud) expect(POSES[pose].armLeft).toBe(POSES[pose].armRight);
    expect(POSES[ANIM_SPEC.bow[ANIM_SPEC.bow.length - 1]?.[0] ?? "stand"].drop).toBe(1);
    expect(PET_SCALE).toBe(1.8);
    expect(MASTER_SCALE).toBe(2.2);
    expect(MASTER_SCALE).toBeGreaterThan(PET_SCALE);
    expect(MAX_PETS).toBe(12);
  });

  it("feet stand on the bottom row and props and effects are rectangular", () => {
    for (const anim of ANIM_IDS) for (const grid of PET_FRAMES[anim]) expect(grid[SPRITE_H - 1]?.replace(/\./g, "").length, anim).toBeGreaterThan(0);
    for (const grid of [...Object.values(PROPS), ...Object.values(EFFECTS)]) {
      check(grid, grid[0]?.length ?? 0, grid.length);
      expect(grid[0]?.length).toBeGreaterThan(0);
    }
  });
});

describe("master director", () => {
  const master = (over: Partial<PetAgent> = {}) => agent({ lastActivityAt: NOW - 1000, ...over });
  const DIRECTORS: DirectorState[] = ["conduct", "waiting", "clipboard", "error", "idle", "sleeping"];

  it("conducts only while at least one agent is running, waits when all agents wait", () => {
    expect(directorMoodFor(master(), 3, 0, 30, NOW).state).toBe("conduct");
    expect(directorMoodFor(master({ lastActivityAt: NOW - SLEEP_AFTER_MS * 2 }), 1, 4, 0, NOW).state).toBe("conduct");
    expect(directorMoodFor(master(), 0, 3, 0, NOW).state).toBe("waiting");
    expect(directorMoodFor(master({ status: "waiting" }), 0, 0, 0, NOW).state).toBe("waiting");
    expect(directorMoodFor(master({ currentAction: "Bash: x" }), 0, 2, 0, NOW).state).toBe("waiting");
  });

  it("checks the clipboard when working alone and sleeps when everything is idle", () => {
    expect(directorMoodFor(master({ currentAction: "Read a.ts" }), 0, 0, 0, NOW).state).toBe("clipboard");
    expect(directorMoodFor(master(), 0, 0, 0, NOW).state).toBe("idle");
    expect(directorMoodFor(master({ lastActivityAt: NOW - SLEEP_AFTER_MS - 1 }), 0, 0, 0, NOW)).toEqual({ state: "sleeping", intensity: 0 });
    expect(directorMoodFor(master({ status: "done", endedAt: NOW - 1000 }), 0, 0, 0, NOW).state).toBe("sleeping");
    expect(directorMoodFor(master({ status: "failed", failed: true }), 2, 0, 0, NOW).state).toBe("error");
    expect(directorPetState("conduct")).toBe("working");
    expect(directorPetState("waiting")).toBe("waiting");
  });

  it("master poses follow its own table: waiting is foot tap, watch or clipboard, never conducting or waving", () => {
    const rng = mulberry32(13);
    for (const director of DIRECTORS) {
      const allowed = new Set(Object.keys(DIRECTOR_REST[director]));
      for (let i = 0; i < 1000; i += 1) {
        const rest = pickRest(rng, directorPetState(director), REQUESTS[i % REQUESTS.length], director);
        expect(allowed.has(rest), `${director} ${rest}`).toBe(true);
        if (director !== "conduct") expect(rest).not.toBe("conduct");
        expect(emoteFor(directorPetState(director), rest)).not.toBe("bang");
      }
    }
    expect(Object.keys(DIRECTOR_REST.waiting).sort()).toEqual(["clipboard", "tap", "watch"]);
    expect(Object.keys(DIRECTOR_REST.conduct)).toEqual(["conduct"]);
  });

  it("derives dispatch, point and applaud gestures only from actual agent events", () => {
    const prev = new Map([
      ["a", { status: "running" as const, toolCount: 2 }],
      ["b", { status: "running" as const, toolCount: 5 }],
      ["c", { status: "done" as const, toolCount: 1 }]
    ]);
    const same = [...prev].map(([id, v]) => ({ id, ...v }));
    expect(directorEvents(prev, same)).toEqual([]);
    const events = directorEvents(prev, [
      { id: "a", status: "running", toolCount: 3 },
      { id: "b", status: "done", toolCount: 5 },
      { id: "c", status: "done", toolCount: 1 },
      { id: "d", status: "running", toolCount: 0 },
      { id: "e", status: "done", toolCount: 0 }
    ]);
    expect(events).toEqual([
      { kind: "point", agentId: "a" },
      { kind: "applaud", agentId: "b" },
      { kind: "dispatch", agentId: "d" }
    ]);
    expect(strongestEvent(events)).toEqual({ kind: "dispatch", agentId: "d" });
    expect(strongestEvent([])).toBeNull();
  });

  it("stays mostly at the master column", () => {
    const refs: PlanRefs = { home: "master", homeInset: 9, neighbour: "tile:a", director: true };
    const rng = mulberry32(21);
    const counts = new Map<string, number>();
    for (let i = 0; i < 2000; i += 1) {
      const p = pickPattern(rng, { state: "working", intensity: 0.5 }, contextFor(refs));
      counts.set(p, (counts.get(p) ?? 0) + 1);
    }
    expect([...counts.keys()].sort()).toEqual(Object.keys(DIRECTOR_PATTERNS.awake).sort());
    expect(counts.get("topWalk") ?? 0).toBeGreaterThan(1400);
    for (let i = 0; i < 300; i += 1) expect(Object.keys(DIRECTOR_PATTERNS.asleep)).toContain(pickPattern(rng, { state: "sleeping", intensity: 0 }, contextFor(refs)));
    expect(buildPlan("topWalk", rng, { state: "working", intensity: 1 }, refs).every((s) => s.kind !== "move" || s.gait === "walk")).toBe(true);
  });
});

describe("pet grab physics", () => {
  const bounds = { width: 1440, floor: 900 };
  const ledges: Ledge[] = [
    { id: "top", x1: 400, x2: 900, y: 200 },
    { id: "mid", x1: 400, x2: 900, y: 500 },
    { id: "low", x1: 400, x2: 900, y: 800 }
  ];

  it("the pendulum follows lateral cursor speed up to 35 degrees and damps back to rest", () => {
    let swing: Swing = { angle: 0, omega: 0 };
    let peak = 0;
    for (let i = 0; i < 60; i += 1) {
      swing = stepSwing(swing, 3000, 16);
      peak = Math.max(peak, Math.abs(swing.angle));
      expect(Math.abs(swing.angle)).toBeLessThanOrEqual(SWING_MAX + 1e-9);
    }
    expect(swing.angle).toBeLessThan(0);
    expect(peak).toBeGreaterThan(SWING_MAX * 0.8);
    expect(stepSwing({ angle: 0, omega: 0 }, -500, 16).omega).toBeGreaterThan(0);
    const amplitudes: number[] = [];
    for (let i = 0; i < 400; i += 1) {
      swing = stepSwing(swing, 0, 16);
      if (i % 100 === 99) amplitudes.push(Math.abs(swing.angle) + Math.abs(swing.omega));
    }
    expect(amplitudes[1]).toBeLessThan((amplitudes[0] ?? 0) + 1e-9);
    expect(Math.abs(swing.angle)).toBeLessThan(0.01);
    expect(Math.abs(swing.omega)).toBeLessThan(0.05);
  });

  it("throw velocity comes from the last 80 ms of pointer movement and is capped", () => {
    const samples = [
      { x: 0, y: 0, t: 0 },
      { x: 500, y: 0, t: 900 },
      { x: 520, y: -10, t: 940 },
      { x: 560, y: -30, t: 980 },
      { x: 600, y: -50, t: 1000 }
    ];
    const v = throwVelocity(samples, 1000);
    expect(v.vx).toBeCloseTo((600 - 520) / 0.06, 3);
    expect(v.vy).toBeCloseTo((-50 + 10) / 0.06, 3);
    expect(throwVelocity(samples, 5000)).toEqual({ vx: 0, vy: 0 });
    expect(throwVelocity([{ x: 0, y: 0, t: 0 }], 0)).toEqual({ vx: 0, vy: 0 });
    const fast = throwVelocity([{ x: 0, y: 0, t: 0 }, { x: 4000, y: 0, t: 50 }], 50);
    expect(Math.hypot(fast.vx, fast.vy)).toBeCloseTo(THROW_MAX, 3);
  });

  it("a slow fall catches the first ledge, a fast one skips it and catches a later one", () => {
    const slow = flyUntilCaught({ x: 600, y: 150, vx: 0, vy: 0 }, bounds, ledges);
    expect(slow.caught.id).toBe("top");
    expect(slow.missed).toEqual([]);
    const fast = flyUntilCaught({ x: 600, y: 150, vx: 0, vy: 1500 }, bounds, ledges);
    expect(fast.missed[0]).toBe("top");
    expect(["mid", "low", FLOOR]).toContain(fast.caught.id);
    const faster = flyUntilCaught({ x: 600, y: 150, vx: 0, vy: 2500 }, bounds, ledges);
    expect(faster.missed.length).toBeGreaterThanOrEqual(fast.missed.length);
    const rising = stepFlight({ x: 600, y: 210, vx: 0, vy: -800 }, 16, bounds, ledges);
    expect(rising.caught).toBeNull();
    expect(rising.missed).toBeNull();
    const single = stepFlight({ x: 600, y: 195, vx: 0, vy: CATCH_SPEED * 2 }, 16, bounds, ledges);
    expect(single.missed?.id).toBe("top");
    expect(Math.hypot(single.body.vx, single.body.vy)).toBeLessThan(CATCH_SPEED * 2);
  });

  it("every throw ends caught, at the latest on the bottom edge, and bounces off the screen edges", () => {
    const rng = mulberry32(77);
    for (let i = 0; i < 300; i += 1) {
      const start = { x: rng() * bounds.width, y: rng() * bounds.floor, vx: (rng() - 0.5) * 2 * THROW_MAX, vy: (rng() - 0.5) * 2 * THROW_MAX };
      const flight = flyUntilCaught(start, bounds, i % 3 === 0 ? [] : ledges);
      expect(flight.ms).toBeLessThan(8000);
      expect(flight.caught.y).toBeLessThanOrEqual(bounds.floor);
      if (i % 3 === 0) expect(flight.caught.id).toBe(FLOOR);
    }
    const wall = stepFlight({ x: 1435, y: 100, vx: 1000, vy: 0 }, 16, bounds, []);
    expect(wall.body.vx).toBeLessThan(0);
    expect(wall.body.x).toBeLessThanOrEqual(bounds.width);
    expect(Math.abs(wall.body.vx)).toBeLessThan(1000);
    const off = flyUntilCaught({ x: 100, y: 150, vx: 0, vy: 0 }, bounds, ledges);
    expect(off.caught.id).toBe(FLOOR);
  });

  it("hit-tests the sprite box with a few pixels of padding", () => {
    const box = { x: 100, y: 200, w: 32, h: 22 };
    expect(hitTest(100, 190, box)).toBe(true);
    expect(hitTest(119, 203, box)).toBe(true);
    expect(hitTest(125, 190, box)).toBe(false);
    expect(hitTest(100, 170, box)).toBe(false);
  });
});

describe("pet ledge tracking", () => {
  const tile: Box = { left: 400, top: 100, width: 300, height: 500 };

  it("carries a pet with the exact delta of a ledge that only moves", () => {
    const moved: Box = { ...tile, left: 137.5, top: 80 };
    expect(carry({ x: 520, y: 109 }, tile, moved)).toEqual({ x: 257.5, y: 89 });
    expect(carry({ x: 400, y: 350 }, tile, moved)).toEqual({ x: 137.5, y: 330 });
    expect(carry({ x: 700, y: 600 }, tile, moved)).toEqual({ x: 437.5, y: 580 });
    expect(carry({ x: 380, y: 60 }, tile, moved)).toEqual({ x: 117.5, y: 40 });
    expect(carry({ x: 520, y: 109 }, tile, tile)).toEqual({ x: 520, y: 109 });
  });

  it("a scroll in many small steps adds up to the same place as one jump, without drift", () => {
    let box = tile;
    let at = { x: 610, y: 109 };
    for (let i = 0; i < 240; i += 1) {
      const next = { ...box, left: box.left - 3.37 };
      at = carry(at, box, next);
      box = next;
    }
    expect(at.x - box.left).toBeCloseTo(210, 6);
    expect(at.y).toBe(109);
  });

  it("keeps the relative spot along the top when the ledge changes width and never leaves it", () => {
    const narrow: Box = { left: 900, top: 100, width: 150, height: 500 };
    expect(carry({ x: 550, y: 109 }, tile, narrow).x).toBeCloseTo(975, 6);
    expect(carry({ x: 700, y: 109 }, tile, narrow).x).toBeCloseTo(1050, 6);
    expect(carry({ x: 400, y: 109 }, tile, narrow).x).toBeCloseTo(900, 6);
    expect(carry({ x: 712, y: 109 }, tile, narrow).x).toBeCloseTo(1062, 6);
    const rng = mulberry32(5);
    for (let i = 0; i < 200; i += 1) {
      const to: Box = { left: rng() * 1000, top: rng() * 300, width: 60 + rng() * 600, height: 80 + rng() * 600 };
      const p = carry({ x: tile.left + rng() * tile.width, y: tile.top + rng() * tile.height }, tile, to);
      expect(p.x).toBeGreaterThanOrEqual(to.left - 1e-9);
      expect(p.x).toBeLessThanOrEqual(to.left + to.width + 1e-9);
      expect(p.y).toBeGreaterThanOrEqual(to.top - 1e-9);
      expect(p.y).toBeLessThanOrEqual(to.top + to.height + 1e-9);
    }
  });

  it("keeps the distance to the nearer horizontal edge when the ledge changes height", () => {
    const short: Box = { ...tile, top: 300, height: 200 };
    expect(carry({ x: 500, y: 109 }, tile, short).y).toBe(309);
    expect(carry({ x: 500, y: 600 }, tile, short).y).toBe(500);
    expect(carry({ x: 500, y: 590 }, tile, short).y).toBe(490);
    expect(carry({ x: 500, y: 340 }, tile, short).y).toBe(500);
    const screen: Box = { left: 0, top: 0, width: 1440, height: 900 };
    const smaller: Box = { left: 0, top: 0, width: 1000, height: 700 };
    expect(carry({ x: 1440, y: 900 }, screen, smaller)).toEqual({ x: 1000, y: 700 });
    expect(carry({ x: 720, y: 900 }, screen, smaller)).toEqual({ x: 500, y: 700 });
  });

  it("detects moved boxes and reads the position of a view-transition group", () => {
    expect(sameBox(tile, { ...tile })).toBe(true);
    expect(sameBox(tile, { ...tile, left: 400.5 })).toBe(false);
    expect(sameBox(tile, { ...tile, height: 499 })).toBe(false);
    expect(parseTranslate("matrix(1, 0, 0, 1, 12.5, 631.727)")).toEqual({ x: 12.5, y: 631.727 });
    expect(parseTranslate("matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 40, -8, 0, 1)")).toEqual({ x: 40, y: -8 });
    expect(parseTranslate("none")).toBeNull();
    expect(parseTranslate("")).toBeNull();
    expect(parseTranslate("matrix(1, 0, 0, 1, x, 3)")).toBeNull();
  });

  it("cuts a ledge to the visible lane and drops it when nothing is left", () => {
    const ledge: Ledge = { id: "tile:a", x1: 300, x2: 700, y: 109 };
    expect(clipLedge(ledge, 400, 1200)).toEqual({ id: "tile:a", x1: 400, x2: 700, y: 109 });
    expect(clipLedge(ledge, 0, 1200)).toEqual(ledge);
    expect(clipLedge(ledge, 700, 1200)).toBeNull();
    expect(clipLedge(ledge, 0, 300.5)).toBeNull();
  });

  it("a pet whose ledge disappears hops a little and lands on the next ledge below, or on the floor", () => {
    const bounds = { width: 1440, floor: 900 };
    const below: Ledge[] = [
      { id: "card:x", x1: 300, x2: 900, y: 780 },
      { id: "far", x1: 1000, x2: 1400, y: 500 }
    ];
    const reach = 15;
    const body = dropBody({ x: 520, y: 109 }, reach);
    expect(body).toEqual({ x: 520, y: 94, vx: 0, vy: -DROP_HOP });
    let peak = body.y;
    let step = stepFlight(body, 16, bounds, below);
    let last = body.y;
    for (let i = 0; i < 400 && !step.caught; i += 1) {
      peak = Math.min(peak, step.body.y);
      expect(Math.abs(step.body.y - last)).toBeLessThan(40);
      last = step.body.y;
      step = stepFlight(step.body, 16, bounds, below);
    }
    expect(peak).toBeLessThan(body.y);
    expect(body.y - peak).toBeLessThan(30);
    const flight = flyUntilCaught(body, bounds, below, 16, 20000, Number.POSITIVE_INFINITY);
    expect(flight.caught.id).toBe("card:x");
    expect(flight.missed).toEqual([]);
    expect(flight.ms).toBeLessThan(1500);
    expect(flyUntilCaught(body, bounds, below).caught.id).toBe(FLOOR);
    expect(flyUntilCaught(dropBody({ x: 100, y: 109 }, reach), bounds, below, 16, 20000, Number.POSITIVE_INFINITY).caught.id).toBe(FLOOR);
  });
});

describe("which agents get a pet", () => {
  const agents = [
    { id: "run", role: "agent", status: "running" as const },
    { id: "wait", role: "agent", status: "waiting" as const },
    { id: "queued", role: "agent", status: "queued" as const },
    { id: "done", role: "agent", status: "done" as const },
    { id: "failed", role: "agent", status: "failed" as const },
    { id: "docked", role: "agent", status: "running" as const },
    { id: "task:1", role: "agent", kind: "task", status: "running" as const },
    { id: "master", role: "master", status: "running" as const }
  ];

  it("only agents that are active and shown as a tile, in tile order", () => {
    expect(petIdsFor(["wait", "done", "run", "failed", "task:1", "master", "queued"], agents, 11)).toEqual(["wait", "run", "queued"]);
  });

  it("no pet for finished agents on cards, docked agents, tasks or agents that were removed", () => {
    expect(petIdsFor(["done", "failed"], agents, 11)).toEqual([]);
    expect(petIdsFor(["run"], agents, 11)).not.toContain("docked");
    expect(petIdsFor(["task:1"], agents, 11)).toEqual([]);
    expect(petIdsFor(["gone", "run"], agents, 11)).toEqual(["run"]);
    expect(petIdsFor(["run", "wait"], [], 11)).toEqual([]);
  });

  it("a finished agent loses its pet at once, and the count never exceeds the room", () => {
    const before = petIdsFor(["run", "wait"], agents, 11);
    const after = petIdsFor(["run", "wait"], agents.map((a) => (a.id === "run" ? { ...a, status: "done" as const } : a)), 11);
    expect(before).toEqual(["run", "wait"]);
    expect(after).toEqual(["wait"]);
    expect(petIdsFor(["run", "wait", "queued"], agents, 2)).toEqual(["run", "wait"]);
    expect(petIdsFor(["run", "run", "wait"], agents, 11)).toEqual(["run", "wait"]);
  });
});
