export const SPRITE_W = 18;
export const SPRITE_H = 12;

export const PALETTE_CHARS = ".kbdewpyrgncuvto";
export const BODY_CHARS = "kbd";

export type Grid = readonly string[];

export type PoseId = "stand" | "stepA" | "stepB" | "low" | "armHigh" | "armMid" | "cheerA" | "cheerB" | "crossed" | "crossedTap" | "hangA" | "hangB";

export type FaceId = "open" | "blink" | "happy" | "dizzyA" | "dizzyB" | "up" | "down" | "yawn" | "wide";

export type AnimId =
  | "idle"
  | "walk"
  | "sit"
  | "thinking"
  | "working"
  | "waving"
  | "error"
  | "happy"
  | "sleeping"
  | "conduct"
  | "tapping"
  | "point"
  | "dispatch"
  | "applaud"
  | "bow"
  | "watch"
  | "yawn"
  | "lean"
  | "scratch"
  | "slump"
  | "held"
  | "dangle";

export const ANIM_IDS: readonly AnimId[] = ["idle", "walk", "sit", "thinking", "working", "waving", "error", "happy", "sleeping", "conduct", "tapping", "point", "dispatch", "applaud", "bow", "watch", "yawn", "lean", "scratch", "slump", "held", "dangle"];

export const BODY_TOP = 2;
export const BODY_BOTTOM = 9;
export const BODY_LEFT = 3;
export const BODY_RIGHT = 14;
export const ARM_ROW = 4;
const EYE_COLUMNS: readonly [number, number] = [6, 11];
const EYE_ROW = 4;
const LEG_COLUMNS: readonly number[] = [3, 6, 10, 13];

export interface PoseSpec {
  drop: number;
  lifted: readonly number[];
  armLeft: number | null;
  armRight: number | null;
}

export const POSES: Record<PoseId, PoseSpec> = {
  stand: { drop: 0, lifted: [], armLeft: ARM_ROW, armRight: ARM_ROW },
  stepA: { drop: 0, lifted: [0, 2], armLeft: ARM_ROW, armRight: ARM_ROW },
  stepB: { drop: 0, lifted: [1, 3], armLeft: ARM_ROW, armRight: ARM_ROW },
  low: { drop: 1, lifted: [], armLeft: ARM_ROW, armRight: ARM_ROW },
  armHigh: { drop: 0, lifted: [], armLeft: ARM_ROW, armRight: ARM_ROW - 2 },
  armMid: { drop: 0, lifted: [], armLeft: ARM_ROW, armRight: ARM_ROW - 1 },
  cheerA: { drop: 0, lifted: [], armLeft: ARM_ROW - 2, armRight: ARM_ROW - 2 },
  cheerB: { drop: 0, lifted: [], armLeft: ARM_ROW - 1, armRight: ARM_ROW - 1 },
  crossed: { drop: 0, lifted: [], armLeft: null, armRight: null },
  crossedTap: { drop: 0, lifted: [3], armLeft: null, armRight: null },
  hangA: { drop: 0, lifted: [0, 2], armLeft: ARM_ROW - 2, armRight: ARM_ROW - 2 },
  hangB: { drop: 0, lifted: [1, 3], armLeft: ARM_ROW - 2, armRight: ARM_ROW - 2 }
};

const EYES: Record<FaceId, { dy: number; rows: readonly string[] }> = {
  open: { dy: 0, rows: [".e.", ".e."] },
  blink: { dy: 1, rows: ["eee"] },
  happy: { dy: 0, rows: [".e.", "e.e"] },
  dizzyA: { dy: -1, rows: ["e.e", ".e.", "e.e"] },
  dizzyB: { dy: -1, rows: [".e.", "eee", ".e."] },
  up: { dy: -1, rows: [".e.", ".e."] },
  down: { dy: 1, rows: [".e.", ".e."] },
  yawn: { dy: 0, rows: ["eee"] },
  wide: { dy: -1, rows: ["eee", "e.e", "eee"] }
};

function put(rows: string[][], x: number, y: number, ch: string): void {
  const row = rows[y];
  if (!row || x < 0 || x >= row.length) return;
  row[x] = ch;
}

function arm(rows: string[][], left: boolean, top: number): void {
  const outer = left ? 0 : SPRITE_W - 1;
  const step = left ? 1 : -1;
  for (let i = 0; i < 3; i += 1) {
    put(rows, outer + step * i, top, "k");
    put(rows, outer + step * i, top + 3, "k");
  }
  for (let dy = 1; dy <= 2; dy += 1) {
    put(rows, outer, top + dy, "k");
    for (let i = 1; i <= 3; i += 1) put(rows, outer + step * i, top + dy, "b");
  }
}

export function composeFrame(pose: PoseId, face: FaceId): Grid {
  const spec = POSES[pose];
  const rows = Array.from({ length: SPRITE_H }, () => new Array<string>(SPRITE_W).fill("."));
  const top = BODY_TOP + spec.drop;
  const bottom = BODY_BOTTOM + spec.drop;
  for (let y = top; y <= bottom; y += 1) {
    for (let x = BODY_LEFT; x <= BODY_RIGHT; x += 1) {
      const edge = y === top || y === bottom || x === BODY_LEFT || x === BODY_RIGHT;
      put(rows, x, y, edge ? "k" : y === bottom - 1 ? "d" : "b");
    }
  }
  if (spec.armLeft !== null) arm(rows, true, spec.armLeft + spec.drop);
  if (spec.armRight !== null) arm(rows, false, spec.armRight + spec.drop);
  if (spec.armLeft === null && spec.armRight === null) {
    for (let x = BODY_LEFT + 2; x <= BODY_RIGHT - 2; x += 1) {
      put(rows, x, top + 5, "k");
      put(rows, x, top + 4, x === 8 || x === 9 ? "k" : "d");
    }
  }
  LEG_COLUMNS.forEach((x, i) => {
    const lifted = spec.lifted.includes(i);
    for (let y = bottom + 1; y < SPRITE_H - (lifted ? 1 : 0); y += 1) {
      put(rows, x, y, "d");
      put(rows, x + 1, y, "d");
    }
  });
  const eyes = EYES[face];
  for (const ex of EYE_COLUMNS) {
    eyes.rows.forEach((line, dy) => {
      for (let dx = 0; dx < line.length; dx += 1) if (line[dx] === "e") put(rows, ex - 1 + dx, EYE_ROW + spec.drop + eyes.dy + dy, "e");
    });
  }
  if (face === "yawn") {
    for (let dy = 2; dy <= 3; dy += 1) {
      put(rows, 8, EYE_ROW + spec.drop + dy, "e");
      put(rows, 9, EYE_ROW + spec.drop + dy, "e");
    }
  }
  return rows.map((r) => r.join(""));
}

export const ANIM_SPEC: Record<AnimId, ReadonlyArray<readonly [PoseId, FaceId]>> = {
  idle: [
    ["stand", "open"],
    ["stand", "open"],
    ["stand", "open"],
    ["stand", "open"],
    ["stand", "open"],
    ["stand", "blink"]
  ],
  walk: [
    ["stepA", "open"],
    ["stepB", "open"]
  ],
  sit: [
    ["low", "open"],
    ["low", "open"],
    ["low", "open"],
    ["low", "blink"]
  ],
  thinking: [
    ["stand", "up"],
    ["stand", "up"],
    ["stand", "up"],
    ["stand", "blink"]
  ],
  working: [
    ["stand", "down"],
    ["low", "down"]
  ],
  waving: [
    ["armHigh", "happy"],
    ["armMid", "happy"]
  ],
  error: [
    ["stand", "dizzyA"],
    ["stand", "dizzyB"]
  ],
  happy: [
    ["cheerA", "happy"],
    ["low", "happy"]
  ],
  sleeping: [
    ["low", "blink"],
    ["low", "blink"]
  ],
  conduct: [
    ["armHigh", "open"],
    ["armMid", "open"],
    ["armHigh", "open"],
    ["stand", "open"]
  ],
  tapping: [
    ["crossedTap", "open"],
    ["crossed", "open"],
    ["crossedTap", "open"],
    ["crossed", "blink"]
  ],
  point: [
    ["stand", "open"],
    ["stand", "open"]
  ],
  dispatch: [
    ["armHigh", "open"],
    ["armMid", "open"],
    ["stand", "open"],
    ["stand", "open"]
  ],
  applaud: [
    ["cheerA", "happy"],
    ["cheerB", "happy"]
  ],
  bow: [
    ["stand", "blink"],
    ["low", "blink"],
    ["low", "blink"],
    ["low", "blink"]
  ],
  watch: [
    ["armMid", "down"],
    ["armMid", "down"],
    ["armMid", "down"],
    ["armMid", "blink"]
  ],
  yawn: [
    ["stand", "open"],
    ["stand", "yawn"],
    ["stand", "yawn"],
    ["stand", "blink"]
  ],
  lean: [
    ["crossed", "open"],
    ["crossed", "open"],
    ["crossed", "open"],
    ["crossed", "blink"]
  ],
  scratch: [
    ["armMid", "up"],
    ["armHigh", "up"]
  ],
  slump: [
    ["low", "dizzyA"],
    ["low", "dizzyB"]
  ],
  held: [
    ["hangA", "wide"],
    ["hangB", "wide"]
  ],
  dangle: [
    ["cheerA", "open"],
    ["cheerA", "open"],
    ["cheerA", "blink"]
  ]
};

function buildFrames(): Record<AnimId, Grid[]> {
  const out = {} as Record<AnimId, Grid[]>;
  for (const anim of ANIM_IDS) out[anim] = ANIM_SPEC[anim].map(([pose, face]) => composeFrame(pose, face));
  return out;
}

export const PET_FRAMES: Record<AnimId, Grid[]> = buildFrames();

export type PropId = "laptop" | "pencil" | "magnifier" | "globe" | "buddy" | "gear" | "clipboard" | "batonUp" | "batonFlat" | "watch";

export const PROPS: Record<PropId, Grid> = {
  laptop: [".nnnnnn.", ".ncccwn.", ".nwcccn.", ".nnnnnn.", "gggggggg"],
  pencil: ["....rr", "...yyr", "..yyy.", ".yyy..", "wyy...", "ew...."],
  magnifier: [".ggg...", "gcwcg..", "gcccg..", "gcccg..", ".gggy..", "....yy.", ".....yy"],
  globe: [".uuuu.", "uvvuuu", "uvuuvu", "uuuvvu", "uuvvuu", ".uuuu."],
  buddy: ["kkkkkkkk", "kbebbebk", "kbbbbbbk", "kkkkkkkk", ".d.dd.d."],
  gear: [".g.g.", "ggggg", ".gng.", "ggggg", ".g.g."],
  clipboard: [".nnn.", "gwwwg", "gwnwg", "gwwwg", "gwnwg", "ggggg"],
  batonUp: ["....t", "...t.", "..t..", ".t...", "t...."],
  batonFlat: ["ttttt"],
  watch: [".g.", "gwg", ".g."]
};

export type EffectId = "zed" | "spark" | "bang" | "question" | "dot" | "star" | "dash";

export const EFFECTS: Record<EffectId, Grid> = {
  zed: ["tttt", "..t.", ".t..", "tttt"],
  spark: [".y.", "ywy", ".y."],
  bang: ["yy", "yy", "yy", "..", "yy"],
  question: ["tt.", "..t", ".t.", "...", ".t."],
  dot: ["t"],
  star: ["y"],
  dash: ["tt"]
};

export interface Tint {
  body: string;
  ink: string;
}

function parse(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function mixHex(a: string, b: string, t: number): string {
  const pa = parse(a);
  const pb = parse(b);
  const c = pa.map((v, i) => Math.round(v + ((pb[i] ?? 0) - v) * t));
  return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function luma(hex: string): number {
  const [r, g, b] = parse(hex);
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrast(a: string, b: string): number {
  const la = luma(a);
  const lb = luma(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export const EYE_DARK = "#1b1716";
export const EYE_LIGHT = "#fff6ea";

export function eyeFor(body: string): string {
  return contrast(EYE_DARK, body) >= 3 ? EYE_DARK : EYE_LIGHT;
}

export function colorsFor(tint: Tint): Record<string, string> {
  return {
    k: mixHex(tint.body, "#000000", 0.4),
    b: tint.body,
    d: mixHex(tint.body, "#000000", 0.18),
    e: eyeFor(tint.body),
    w: "#ffffff",
    p: mixHex(tint.body, "#ffffff", 0.45),
    y: "#ffc94d",
    r: "#ff5a6e",
    g: "#a3a8ae",
    n: "#2e3238",
    c: "#6fe3ff",
    u: "#5a9bff",
    v: "#5dcf7a",
    t: tint.ink,
    o: "#b87514"
  };
}
