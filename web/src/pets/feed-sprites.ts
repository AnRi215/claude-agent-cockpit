import { ARM_ROW, BODY_LEFT, BODY_RIGHT, BODY_TOP, POSES, composeFrame, type FaceId, type Grid, type PoseId } from "./sprites";

/*
 * Feeding feature: bowl, token, and the Clawd frames that go with them.
 * The dark token gold "o" (#b87514) is part of PALETTE_CHARS and colorsFor(): it reads on the light and the dark theme.
 */

/* ---------- bowl ---------- */

/* Bowl and loose tokens are drawn a third larger than a Clawd (PET_SCALE 1.8) so they are easy to grab.
   A token that sits in a mouth or on a Clawd is drawn at that Clawd's own scale. */
export const FEED_SCALE = 2.4;
/* Pointer targets, in CSS px around the sprite centre: sprites this small need a padded hit box. */
export const BOWL_HIT = { w: 48, h: 36 };
export const TOKEN_HIT = 28;

export const BOWL_W = 16;
export const BOWL_H = 10;

export type BowlId = "full" | "low" | "empty";

/* Anchor: bottom centre. The rim is row 3, so a token leaves and enters the bowl at grid (8, 2). */
export const BOWL: Record<BowlId, Grid> = {
  full: [
    ".....ooo..oo....",
    "...ooywyooyyoo..",
    "..oyyoyyywoyyyo.",
    "nnnnnnnnnnnnnnnn",
    "nwwggggggggggggn",
    ".nwgggggggggggn.",
    ".nguuuuuuuuuugn.",
    "..nggggggggggn..",
    "...nnnnnnnnnn...",
    "....nn....nn...."
  ],
  low: [
    "................",
    "................",
    "....ooo...oo....",
    "nnnnnnnnnnnnnnnn",
    "nwwggggggggggggn",
    ".nwgggggggggggn.",
    ".nguuuuuuuuuugn.",
    "..nggggggggggn..",
    "...nnnnnnnnnn...",
    "....nn....nn...."
  ],
  empty: [
    "................",
    "................",
    "................",
    "nnnnnnnnnnnnnnnn",
    "nwwggggggggggggn",
    ".nwgggggggggggn.",
    ".nguuuuuuuuuugn.",
    "..nggggggggggn..",
    "...nnnnnnnnnn...",
    "....nn....nn...."
  ]
};

export const BOWL_TOKEN_SLOT = { x: 8, y: 2 };

/* Glints that travel over the heap while the bowl is open: [gridX, gridY] of the existing "spark" effect's top-left. */
export const BOWL_GLINTS: ReadonlyArray<readonly [number, number]> = [
  [4, -1],
  [10, -2],
  [7, 0]
];
export const BOWL_GLINT_MS = 1400;
export const BOWL_GLINT_SHOWN_MS = 260;

/* ---------- token ---------- */

export const TOKEN_W = 7;
export const TOKEN_H = 7;

/* A coin with an embossed "T". Frame 0 is the face; 0-1-2-3 is one half turn, so the loop reads as a spin. */
export const TOKEN: readonly Grid[] = [
  ["..ooo..", ".oyyyo.", "oywwwyo", "oyyoyyo", "oyyoyyo", ".oyyyo.", "..ooo.."],
  ["..ooo..", "..oyo..", ".oywyo.", ".oyoyo.", ".oyoyo.", "..oyo..", "..ooo.."],
  ["...o...", "...o...", "...y...", "...y...", "...o...", "...o...", "...o..."],
  ["..ooo..", "..oyo..", ".oyyyo.", ".oyyyo.", ".oywyo.", "..oyo..", "..ooo.."]
];

export const TOKEN_SPIN_MS = 110;
export const TOKEN_REST_FRAME = 0;

/* ---------- small effects ---------- */

export type FeedEffectId = "heart" | "crumb" | "crumbDark" | "burp" | "pipOn" | "pipOff" | "note";

export const FEED_EFFECTS: Record<FeedEffectId, Grid> = {
  heart: ["r.r", "rrr", ".r."],
  crumb: ["y"],
  crumbDark: ["o"],
  burp: [".tt.", "t..t", ".tt."],
  pipOn: ["yy", "oo"],
  pipOff: ["gg", "gg"],
  note: [".tt", ".t.", "tt.", "tt."]
};

/* ---------- Clawd frames ---------- */

type Stamp = readonly [x: number, y: number, rows: readonly string[]];

/* Stamp rows onto a grid. " " leaves the cell alone, "_" clears it to transparent. */
function edit(base: Grid, stamps: readonly Stamp[]): Grid {
  const rows = base.map((r) => r.split(""));
  for (const [x, y, lines] of stamps) {
    lines.forEach((line, dy) => {
      for (let dx = 0; dx < line.length; dx += 1) {
        const ch = line[dx];
        const row = rows[y + dy];
        if (!ch || ch === " " || !row || x + dx < 0 || x + dx >= row.length) continue;
        row[x + dx] = ch === "_" ? "." : ch;
      }
    });
  }
  return rows.map((r) => r.join(""));
}

/* Eyes: each entry is the pair of 3-wide columns around x=6 and x=11, placed at EYE_ROW + drop + dy. */
type EyeId = "look" | "lookUp" | "shut" | "happy" | "wide" | "none";

const EYE_SHAPES: Record<Exclude<EyeId, "none">, { dy: number; rows: readonly string[] }> = {
  look: { dy: 0, rows: [" ee", " ee"] },
  lookUp: { dy: -1, rows: [" ee", " ee"] },
  shut: { dy: 1, rows: ["eee"] },
  happy: { dy: 0, rows: [" e ", "e e"] },
  wide: { dy: -1, rows: ["eee", "e e", "eee"] }
};

/* Mouths, placed at x=7, y = 6 + drop. */
type MouthId = "none" | "open" | "gape" | "chewWide" | "chewSmall" | "smile" | "drool";

/* Rows the left and the right arm are lowered by, relative to the arm row of the pose. */
type ArmShift = readonly [left: number, right: number];

const MOUTHS: Record<MouthId, readonly string[]> = {
  none: [],
  open: [" ee ", " ee "],
  gape: ["eeee", "erre"],
  chewWide: ["    ", "eeee"],
  chewSmall: ["    ", " ee "],
  smile: ["e  e", " ee "],
  drool: ["    ", " ee ", "   c"]
};

interface FrameSpec {
  pose: PoseId;
  eyes: EyeId;
  mouth: MouthId;
  arms?: ArmShift;
  blush?: boolean;
  cheeks?: boolean;
}

function build(spec: FrameSpec): Grid {
  const drop = POSES[spec.pose].drop;
  const top = BODY_TOP + drop;
  const stamps: Stamp[] = [];
  const blank = "bbbb";
  /* wipe the face area so any eye shape can be drawn */
  stamps.push([5, top + 1, [blank, blank, blank]], [10, top + 1, [blank, blank, blank]]);
  if (spec.arms) {
    /* take off the side arms that composeFrame drew, close the body outline, and draw them again lower down */
    const armTop = (POSES[spec.pose].armLeft ?? ARM_ROW) + drop;
    const gone = ["___", "___", "___", "___"];
    stamps.push([0, armTop, gone], [BODY_RIGHT + 1, armTop, gone], [BODY_LEFT, armTop + 1, ["k", "k"]], [BODY_RIGHT, armTop + 1, ["k", "k"]]);
    stamps.push([0, armTop + spec.arms[0], ["kkk", "kbbb", "kbbb", "kkk"]], [BODY_RIGHT, armTop + spec.arms[1], [" kkk", "bbbk", "bbbk", " kkk"]]);
  }
  const base = composeFrame(spec.pose, "open" satisfies FaceId);
  if (spec.eyes !== "none") {
    const eye = EYE_SHAPES[spec.eyes];
    stamps.push([5, ARM_ROW + drop + eye.dy, eye.rows], [10, ARM_ROW + drop + eye.dy, eye.rows]);
  }
  if (spec.blush) stamps.push([4, top + 4, ["r"]], [13, top + 4, ["r"]]);
  if (spec.cheeks) stamps.push([5, top + 5, ["p"]], [12, top + 5, ["p"]]);
  stamps.push([7, top + 4, MOUTHS[spec.mouth]]);
  return edit(base, stamps);
}

export type FeedAnimId = "wantWalk" | "wantWait" | "chomp" | "eat" | "yum" | "full" | "fullWalk";

export interface FeedAnim {
  /* one entry per frame */
  spec: readonly FrameSpec[];
  /* ms per frame, same length as spec */
  frameMs: readonly number[];
  /* true: repeat while the state lasts. false: play once and hold the last frame. */
  loop: boolean;
}

const f = (pose: PoseId, eyes: EyeId, mouth: MouthId, extra: Partial<FrameSpec> = {}): FrameSpec => ({ pose, eyes, mouth, ...extra });

export const FEED_ANIM_SPEC: Record<FeedAnimId, FeedAnim> = {
  /* walking to the bowl: normal gait, eyes locked on the bowl (facing must point at it) */
  wantWalk: {
    spec: [f("stepA", "look", "none"), f("stepB", "look", "chewSmall")],
    frameMs: [110, 110],
    loop: true
  },
  /* waiting at the bowl: stares, then a little "me, me!" reach with a drop of drool */
  wantWait: {
    spec: [f("stand", "look", "none"), f("stand", "look", "chewSmall"), f("cheerB", "lookUp", "open"), f("cheerB", "lookUp", "drool"), f("stand", "look", "chewSmall"), f("stand", "shut", "none")],
    frameMs: [300, 300, 180, 260, 300, 120],
    loop: true
  },
  /* the token arrives: big eyes and a gaping mouth with the claws thrown up, then a snap down onto it */
  chomp: {
    spec: [f("cheerA", "wide", "gape"), f("cheerB", "wide", "gape"), f("low", "shut", "chewWide", { cheeks: true })],
    frameMs: [120, 90, 110],
    loop: false
  },
  /* munch loop: stuffed cheeks, the body bobs and the claws pump along */
  eat: {
    spec: [
      f("cheerB", "happy", "chewWide", { cheeks: true }),
      f("low", "happy", "chewSmall", { cheeks: true }),
      f("cheerB", "happy", "chewWide", { cheeks: true }),
      f("low", "shut", "chewSmall", { cheeks: true })
    ],
    frameMs: [120, 120, 120, 120],
    loop: true
  },
  /* joy after each token: a two-beat cheer with a smile and a blush */
  yum: {
    spec: [f("cheerA", "happy", "smile", { blush: true }), f("low", "happy", "smile", { blush: true }), f("cheerA", "happy", "smile", { blush: true }), f("stand", "happy", "smile", { blush: true })],
    frameMs: [150, 150, 150, 200],
    loop: false
  },
  /* after the fifth token: plops down with the claws low on the tummy, drums on it claw by claw, burps, sighs */
  full: {
    spec: [
      f("low", "wide", "chewSmall", { arms: [1, 1] }),
      f("low", "shut", "smile", { arms: [1, 0], blush: true }),
      f("low", "shut", "smile", { arms: [0, 1], blush: true }),
      f("low", "shut", "smile", { arms: [1, 0], blush: true }),
      f("low", "shut", "smile", { arms: [0, 1], blush: true }),
      f("low", "shut", "smile", { arms: [1, 0], blush: true }),
      f("low", "shut", "smile", { arms: [1, 1], blush: true }),
      f("low", "wide", "open", { arms: [1, 1] }),
      f("low", "happy", "smile", { arms: [1, 1], blush: true })
    ],
    frameMs: [260, 170, 170, 170, 170, 170, 260, 420, 700],
    loop: false
  },
  /* the walk home: the normal gait with a content smile */
  fullWalk: {
    spec: [f("stepA", "happy", "smile"), f("stepB", "happy", "smile")],
    frameMs: [170, 170],
    loop: true
  }
};

export const FEED_ANIM_IDS: readonly FeedAnimId[] = ["wantWalk", "wantWait", "chomp", "eat", "yum", "full", "fullWalk"];

function buildAll(): Record<FeedAnimId, Grid[]> {
  const out = {} as Record<FeedAnimId, Grid[]>;
  for (const id of FEED_ANIM_IDS) out[id] = FEED_ANIM_SPEC[id].spec.map(build);
  return out;
}

/* Same shape as PET_FRAMES: 18x12 grids, drawn with the same origin and scale. */
export const FEED_FRAMES: Record<FeedAnimId, Grid[]> = buildAll();

/* The pose behind each frame, for code that reads POSES[...] (hand row, drop) like paint() does. */
export function feedPose(anim: FeedAnimId, index: number): PoseId {
  return FEED_ANIM_SPEC[anim].spec[index]?.pose ?? "stand";
}

export function feedAnimMs(anim: FeedAnimId): number {
  return FEED_ANIM_SPEC[anim].frameMs.reduce((a, b) => a + b, 0);
}

/* Frame index at time t (ms since the animation started). */
export function feedFrameAt(anim: FeedAnimId, t: number): number {
  const { frameMs, loop } = FEED_ANIM_SPEC[anim];
  const total = feedAnimMs(anim);
  let rest = loop ? t % total : Math.min(t, total - 1);
  for (let i = 0; i < frameMs.length; i += 1) {
    rest -= frameMs[i] ?? 0;
    if (rest < 0) return i;
  }
  return frameMs.length - 1;
}

/* ---------- particles and overlays, as data ---------- */

/* Mouth position in sprite grid cells, before facing is applied (mirror x around 9 when facing is -1). */
export const MOUTH = { x: 9, y: 7 };

export interface Burst {
  effect: FeedEffectId | "spark" | "star";
  /* emission times in ms after the animation starts */
  at: readonly number[];
  /* start offset from MOUTH in grid cells, spread is +/- */
  from: { x: number; y: number; spreadX: number };
  /* velocity in grid cells per second, gravity in cells per second squared (y grows downward) */
  vx: readonly [number, number];
  vy: readonly [number, number];
  gravity: number;
  lifeMs: number;
  /* particles per emission */
  count: number;
}

export const FEED_BURSTS: Partial<Record<FeedAnimId, readonly Burst[]>> = {
  eat: [
    { effect: "crumb", at: [120, 360, 600], from: { x: 0, y: 0, spreadX: 2 }, vx: [-9, 9], vy: [-14, -8], gravity: 60, lifeMs: 420, count: 2 },
    { effect: "crumbDark", at: [240, 480], from: { x: 0, y: 0, spreadX: 2 }, vx: [-7, 7], vy: [-11, -6], gravity: 60, lifeMs: 380, count: 1 }
  ],
  yum: [{ effect: "heart", at: [0], from: { x: 3, y: -7, spreadX: 0 }, vx: [1, 3], vy: [-9, -7], gravity: 0, lifeMs: 650, count: 1 }],
  full: [
    { effect: "burp", at: [1540], from: { x: 3, y: -1, spreadX: 0 }, vx: [3, 5], vy: [-8, -6], gravity: 0, lifeMs: 520, count: 1 },
    { effect: "heart", at: [1960, 2200], from: { x: 0, y: -8, spreadX: 4 }, vx: [-2, 2], vy: [-8, -6], gravity: 0, lifeMs: 700, count: 1 }
  ]
};

/* Fullness meter: five pips in a row above the head, shown from the first token until the Clawd is home again. */
export const TOKENS_TO_FULL = 5;
export const PIPS = { gap: 1, above: 3 };

/* ---------- timings (ms) ---------- */

export const FEED_MS = {
  bowlPopIn: 260,
  bowlPopOut: 180,
  bowlFill: [90, 180] as const,
  noticeDelay: [120, 900] as const,
  noticeHop: 300,
  chomp: 320,
  eat: 720,
  yum: 650,
  full: 2490,
  tokenToMouth: 140,
  tokenReturnMin: 380,
  tokenReturnMax: 700,
  tokenPluck: 120,
  lingerAfterFull: 600,
  closeGoodbye: 400
} as const;
