import { describe, expect, it } from "vitest";
import {
  AUTO_CLOSE_MS,
  BOWL_HALF,
  DEFAULT_PET_W,
  Feeder,
  bowlSpot,
  canCatch,
  compactSide,
  hungryMood,
  layoutSlots,
  meal,
  nearestFree,
  nextLeg,
  returnFlight,
  slotKey,
  slotOffset,
  type FeedHost,
  type FeedPet
} from "../../web/src/pets/feed";
import { FEED_ANIM_IDS, FEED_FRAMES, TOKENS_TO_FULL, feedAnimMs, feedFrameAt } from "../../web/src/pets/feed-sprites";
import { FLOOR, type Box, type Ledge } from "../../web/src/pets/physics";
import { PALETTE_CHARS, SPRITE_H, SPRITE_W } from "../../web/src/pets/sprites";

const A: Ledge = { id: "tile:a", x1: 100, x2: 400, y: 50 };
const B: Ledge = { id: "tile:b", x1: 410, x2: 710, y: 50 };
const LOW: Ledge = { id: "card:c", x1: 720, x2: 900, y: 500 };

describe("feeding rules", () => {
  it("counts tokens up to five, then the Clawd is full and catches nothing more", () => {
    let eaten = 0;
    const seen: boolean[] = [];
    for (let i = 0; i < TOKENS_TO_FULL; i += 1) {
      const next = meal(eaten);
      eaten = next.eaten;
      seen.push(next.full);
    }
    expect(eaten).toBe(5);
    expect(seen).toEqual([false, false, false, false, true]);
    expect(meal(5)).toEqual({ eaten: 5, full: true });
    expect(canCatch("wait", 4)).toBe(true);
    expect(canCatch("wait", 5)).toBe(false);
    for (const busy of ["catch", "chomp", "munch", "full", "home", "done", "bye", "back"] as const) expect(canCatch(busy, 0), busy).toBe(false);
    expect(canCatch("joy", 2), "a new token cuts the joy short").toBe(true);
    expect(hungryMood("working")).toBe(true);
    expect(hungryMood("error")).toBe(false);
    expect(hungryMood("sleeping")).toBe(false);
  });

  it("places slots alternately right and left of the bowl with a gap, wider Clawds push the next ring out", () => {
    expect(slotOffset(0, [])).toBeCloseTo(BOWL_HALF + 6 + DEFAULT_PET_W / 2);
    expect(slotOffset(0, [32])).toBeCloseTo(41.2);
    expect(slotOffset(1, [32, 32])).toBeCloseTo(79.2);
    expect(slotOffset(2, [32, 32, 32])).toBeCloseTo(117.2);
    expect(slotOffset(1, [40, 32]) - slotOffset(1, [32, 32])).toBeCloseTo(8);
  });

  it("keeps slots on the bowl's ledge, continues on a neighbour at the same height, drops the rest", () => {
    const slots = layoutSlots({ x: 300, ledge: A }, [A, B, LOW], 1000);
    const right = slots.filter((s) => s.side === 1);
    const left = slots.filter((s) => s.side === -1);
    expect(left.every((s) => s.ledge === A.id && s.x - DEFAULT_PET_W / 2 >= A.x1)).toBe(true);
    expect(right.some((s) => s.ledge === B.id), "slots continue on the next column").toBe(true);
    expect(right.every((s) => s.ledge !== LOW.id)).toBe(true);
    for (const s of slots) expect(Math.abs(s.x - 300)).toBeGreaterThanOrEqual(BOWL_HALF + 6 + DEFAULT_PET_W / 2 - 0.01);
    const xs = slots.map((s) => s.x).sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i += 1) expect((xs[i] ?? 0) - (xs[i - 1] ?? 0), "no two slots overlap").toBeGreaterThanOrEqual(DEFAULT_PET_W);
    const narrow = layoutSlots({ x: 980, ledge: { id: FLOOR, x1: 0, x2: 1000, y: 800 } }, [], 1000);
    expect(narrow.filter((s) => s.side === 1), "no slot beyond the viewport").toEqual([]);
  });

  it("claims the nearest free slot and shuffles the next Clawd inward when one frees up", () => {
    const slots = layoutSlots({ x: 300, ledge: A }, [A], 1000);
    const first = nearestFree(slots, new Set(), { x: 390, y: 50 });
    expect(first?.side).toBe(1);
    const taken = new Set([slotKey(1, 0), slotKey(1, 1)]);
    const next = nearestFree(slots, taken, { x: 390, y: 50 });
    expect(next && slotKey(next.side, next.ring)).not.toMatch(/^1:[01]$/);
    const claims = new Map([[slotKey(1, 1), "x"]]);
    expect(compactSide(slots, claims, 1, () => true)).toMatchObject({ id: "x", to: { side: 1, ring: 0 } });
    expect(compactSide(slots, claims, 1, () => false), "an eating Clawd is not moved").toBeNull();
    expect(compactSide(slots, new Map([[slotKey(1, 0), "y"]]), 1, () => true)).toBeNull();
  });

  it("sends a missed token back in an arc of 380 to 700 ms", () => {
    expect(returnFlight({ x: 0, y: 0 }, { x: 0, y: 0 }).ms).toBe(380);
    expect(returnFlight({ x: 0, y: 0 }, { x: 100, y: 0 })).toEqual({ ms: 440, height: 39 });
    expect(returnFlight({ x: 0, y: 0 }, { x: 2000, y: 0 }).ms).toBe(700);
  });

  it("routes along a ledge, over a narrow seam, or to the edge and then a hop", () => {
    expect(nextLeg({ x: 150, y: 50 }, A, { x: 300, y: 50, ledge: A }, 16)).toMatchObject({ kind: "walk", x: 300, last: true });
    expect(nextLeg({ x: 150, y: 50 }, A, { x: 500, y: 50, ledge: B }, 16)).toMatchObject({ kind: "walk", x: 500, last: true });
    const down = nextLeg({ x: 150, y: 50 }, A, { x: 800, y: 500, ledge: LOW }, 16);
    expect(down).toMatchObject({ kind: "walk", x: 384, last: false });
    expect(nextLeg({ x: 384, y: 50 }, A, { x: 800, y: 500, ledge: LOW }, 16)).toMatchObject({ kind: "hop", x: 736, y: 500, last: false });
  });

  it("puts the bowl on the column nearest the middle, else on the floor right of the master", () => {
    expect(bowlSpot([A, B, { id: "master", x1: 0, x2: 90, y: 50 }], 1000, 800, null)).toEqual({ x: 560, y: 50, ledge: B.id });
    expect(bowlSpot([], 1000, 800, { left: 0, top: 40, width: 400, height: 700 })).toEqual({ x: 700, y: 800, ledge: FLOOR });
  });

  it("has feed frames of sprite size in the shared palette and sane timing", () => {
    const allowed = new Set(PALETTE_CHARS.split(""));
    for (const id of FEED_ANIM_IDS) {
      for (const grid of FEED_FRAMES[id]) {
        expect(grid).toHaveLength(SPRITE_H);
        for (const row of grid) {
          expect(row).toHaveLength(SPRITE_W);
          for (const ch of row) expect(allowed.has(ch), `${id}: ${ch}`).toBe(true);
        }
      }
      expect(feedFrameAt(id, 0)).toBe(0);
    }
    expect(feedAnimMs("full")).toBe(2490);
    expect(feedFrameAt("full", 99_999), "one-shot holds the last frame").toBe(8);
    expect(feedFrameAt("wantWait", feedAnimMs("wantWait")), "loops wrap").toBe(0);
  });
});

interface World {
  host: FeedHost;
  pets: FeedPet[];
  released: Array<{ id: string; settle: boolean }>;
  closed: number;
  still: boolean;
}

function pet(id: string, x: number, ledge: Ledge, state = "working"): FeedPet {
  return {
    id,
    master: false,
    scale: 1.8,
    w: SPRITE_W * 1.8,
    h: SPRITE_H * 1.8,
    tint: { body: "#7aa9ff", ink: "#f0eee6" },
    mood: { state },
    retired: false,
    air: null,
    landing: null,
    landedAt: -1e9,
    gesture: null,
    x,
    y: ledge.y,
    facing: 1,
    side: "top",
    sink: 0,
    lift: 0,
    moving: false,
    rest: null,
    visible: true,
    flash: 0,
    puff: 0,
    attachRef: ledge.id,
    attach: null
  };
}

function world(pets: FeedPet[]): World {
  const rects: Record<string, Box> = {
    "tile:a": { left: A.x1, top: A.y - 9, width: A.x2 - A.x1, height: 600 },
    "tile:b": { left: B.x1, top: B.y - 9, width: B.x2 - B.x1, height: 600 },
    [FLOOR]: { left: 0, top: 800, width: 1000, height: 0 }
  };
  const w: World = {
    pets,
    released: [],
    closed: 0,
    still: false,
    host: {
      pets: () => w.pets,
      ledges: () => [A, B],
      rect: (ref) => rects[ref] ?? null,
      view: () => ({ w: 1000, h: 800 }),
      master: () => null,
      still: () => w.still,
      light: () => false,
      ink: () => "#f0eee6",
      now: () => 1e9,
      home: (a) => ({ x: a.id === "p1" ? 380 : 650, y: 50, ref: a.id === "p1" ? "tile:a" : "tile:b" }),
      release: (a, settle) => w.released.push({ id: a.id, settle }),
      sprite: () => {
        throw new Error("no painting in unit tests");
      },
      clip: () => null,
      closed: () => {
        w.closed += 1;
      }
    }
  };
  return w;
}

function run(feeder: Feeder, w: World, ms: number): void {
  for (let t = 0; t < ms; t += 16) {
    feeder.update(16);
    if (w.still) feeder.settleStill();
    else for (const a of w.pets) feeder.drive(a, 16);
  }
}

function status(feeder: Feeder): Map<string, { eaten: number; phase: string; slot: string }> {
  const ds: Record<string, string | undefined> = {};
  feeder.report(ds);
  const out = new Map<string, { eaten: number; phase: string; slot: string }>();
  for (const entry of (ds.fed ?? "").split(";").filter(Boolean)) {
    const [id = "", eaten = "0", phase = "", , , slot = "-"] = entry.split(",");
    out.set(id, { eaten: Number(eaten), phase, slot });
  }
  return out;
}

function give(feeder: Feeder, a: FeedPet): void {
  const b = feeder.bowl;
  expect(feeder.down(b.x, b.y - 18, 1), "the heap hands out a token").toBe(true);
  feeder.move(a.x, a.y - a.h / 2, 1);
  feeder.update(16);
  feeder.up(a.x, a.y - a.h / 2, 1);
}

describe("feeder", () => {
  it("Clawds notice the bowl, take separate slots, eat five tokens, get full, go home, closing resets", () => {
    const w = world([pet("p1", 200, A), pet("p2", 600, B), pet("p3", 150, A, "sleeping")]);
    const feeder = new Feeder(w.host);
    feeder.open();
    run(feeder, w, 14_000);
    const st = status(feeder);
    expect(st.get("p1")?.phase).toBe("wait");
    expect(st.get("p2")?.phase).toBe("wait");
    expect(st.has("p3"), "a sleeping Clawd stays asleep").toBe(false);
    expect(st.get("p1")?.slot).not.toBe(st.get("p2")?.slot);
    const [p1, p2] = w.pets;
    if (!p1 || !p2) throw new Error("pets");
    expect(Math.abs(p1.x - p2.x)).toBeGreaterThanOrEqual(DEFAULT_PET_W);
    expect(p1.facing, "facing the bowl").toBe(feeder.bowl.x > p1.x ? 1 : -1);

    for (let n = 1; n <= 5; n += 1) {
      give(feeder, p1);
      run(feeder, w, n < 5 ? 1900 : 1300);
      expect(status(feeder).get("p1")?.eaten).toBe(n);
    }
    expect(status(feeder).get("p1")?.phase).toBe("full");
    give(feeder, p1);
    expect(status(feeder).get("p1")?.eaten, "a full Clawd takes no sixth token").toBe(5);
    run(feeder, w, 3200);
    expect(status(feeder).get("p1")?.phase).toBe("home");
    run(feeder, w, 15_000);
    expect(status(feeder).get("p1")?.phase).toBe("done");
    expect(Math.round(p1.x)).toBe(380);
    expect(w.released).toContainEqual({ id: "p1", settle: true });

    feeder.close();
    run(feeder, w, 6000);
    expect(feeder.finished(), "everyone went home and the bowl is gone").toBe(true);
    feeder.open();
    run(feeder, w, 1500);
    const again = status(feeder).get("p1");
    expect(again?.eaten, "closing reset the counter").toBe(0);
    expect(again?.phase).toMatch(/^(notice|walk|wait)$/);
  });

  it("a token dropped on nothing flies back, a retired Clawd leaves its slot, all full closes the bowl by itself", () => {
    const w = world([pet("p1", 200, A)]);
    const feeder = new Feeder(w.host);
    feeder.open();
    run(feeder, w, 5000);
    const b = feeder.bowl;
    feeder.down(b.x, b.y - 18, 1);
    feeder.up(900, 700, 1);
    const ds: Record<string, string | undefined> = {};
    feeder.report(ds);
    expect(ds.token).toBe("fly");
    run(feeder, w, 800);
    feeder.report(ds);
    expect(ds.token).toBe("");
    expect(status(feeder).get("p1")?.eaten).toBe(0);

    const p1 = w.pets[0];
    if (!p1) throw new Error("pet");
    for (let n = 0; n < 5; n += 1) {
      give(feeder, p1);
      run(feeder, w, 1900);
    }
    run(feeder, w, AUTO_CLOSE_MS + 200);
    expect(w.closed, "the bowl closed 4 s after the last Clawd was full").toBe(1);
    expect(feeder.opened).toBe(false);

    const v = world([pet("q1", 200, A), pet("q2", 600, B)]);
    const second = new Feeder(v.host);
    second.open();
    run(second, v, 6000);
    expect(status(second).get("q1")?.slot).toMatch(/:/);
    v.pets = v.pets.map((x) => (x.id === "q1" ? { ...x, retired: true } : x));
    run(second, v, 100);
    expect(status(second).has("q1"), "the farewell is left to the engine").toBe(false);
  });

  it("with animations off Clawds stand at their slot right away and still eat", () => {
    const w = world([pet("p1", 200, A), pet("p2", 600, B)]);
    w.still = true;
    const feeder = new Feeder(w.host);
    feeder.open();
    run(feeder, w, 32);
    const st = status(feeder);
    expect(st.get("p1")?.phase).toBe("wait");
    expect(st.get("p2")?.phase).toBe("wait");
    const p1 = w.pets[0];
    if (!p1) throw new Error("pet");
    expect(Math.abs(p1.x - feeder.bowl.x)).toBeGreaterThan(30);
    expect(Math.abs(p1.x - feeder.bowl.x)).toBeLessThan(140);
    give(feeder, p1);
    expect(status(feeder).get("p1")).toMatchObject({ eaten: 1, phase: "munch" });
    run(feeder, w, 1300);
    expect(status(feeder).get("p1")?.phase).toBe("wait");
    expect(feeder.wake(), "nothing to redraw while everyone waits").toBeNull();
    feeder.close();
    run(feeder, w, 300);
    expect(feeder.finished()).toBe(true);
  });
});
