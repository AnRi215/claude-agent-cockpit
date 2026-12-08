import type { AgentView } from "../../../shared/protocol";
import { agentColorIndex } from "../format";
import { PALETTES } from "../theme";
import { Feeder, type FeedHost } from "./feed";
import { FEED_FRAMES, feedPose } from "./feed-sprites";
import { MIN_HOLD_MS, TRANSITION_MS, emoteFor, pickRest, REST_ANIM, settle, toolStartEmote, type Held, type RestPose } from "./behaviour";
import { FLOOR, carry, clipLedge, dropBody, hitTest, parseTranslate, sameBox, stepFlight, stepSwing, throwVelocity, type Body, type Box, type Ledge, type Sample, type Swing } from "./physics";
import { SCREEN, hashSeed, mulberry32, nextPlan, paceFor, type Anchor, type Pattern, type PlanRefs, type Rng, type Side, type Step } from "./scheduler";
import { ANIM_SPEC, EFFECTS, PET_FRAMES, POSES, PROPS, SPRITE_H, SPRITE_W, colorsFor, type AnimId, type EffectId, type Grid, type PropId, type Tint } from "./sprites";
import { directorEvents, directorMoodFor, directorPetState, petIdsFor, petMoodFor, strongestEvent, type AgentSnapshot, type DirectorEventKind, type DirectorState, type PetMood, type PetState, type ToolKind } from "./state";

export const PET_SCALE = 1.8;
export const MASTER_SCALE = 2.2;
export const MAX_PETS = 12;
const GEOM_MS = 400;
const HOT_MS = 500;
const REST_AFTER_FALL_MS = 1400;
const GROUP_PREFIX = "::view-transition-group(";
const STILL_MS = 600;
const WALK_SPEED = 36;
const SINK_MS = 320;
const FAREWELL_MS = 1300;
const TILE_INSET = 9;
const QUERY_LIMIT = 48;
const GESTURE_MS: Record<DirectorEventKind, number> = { dispatch: 1500, applaud: 1600, point: 1100 };
const POINT_GAP_MS = 5000;
const LEAVE_SPREAD_MS = 450;
const LEAVE_STAGGER_MS = 90;
const LEAVE_WAVE_MS = 360;

const TOOL_PROP: Record<ToolKind, PropId> = { bash: "laptop", edit: "pencil", read: "magnifier", web: "globe", agent: "buddy", other: "gear" };

type Rect = Box;

type GestureKind = DirectorEventKind | "bye" | "hello";

const HELLO_MS = 900;
const HELLO_WINDOW_MS = 2500;
const FLASH_MS = 700;
const HANG = 0.7;
const DANGLE_MS = 450;
const PULL_MS = 300;
const PUFF_MS = 320;
const WHOOSH_MS = 260;
const HOVER_MS = 60;
const CONTROLS = 'button, a, select, input, textarea, label, [role="button"], [contenteditable], .tile-ctl, .tile-grip, .lane-nav';

interface Air {
  held: boolean;
  thrown: boolean;
  body: Body;
  angle: number;
  spin: number;
}

interface Grab {
  id: string;
  pointer: number;
  x: number;
  y: number;
  samples: Sample[];
  swing: Swing;
}

interface Actor {
  id: string;
  master: boolean;
  director: DirectorState | null;
  scale: number;
  w: number;
  h: number;
  tint: Tint;
  rng: Rng;
  mood: PetMood;
  x: number;
  y: number;
  visible: boolean;
  facing: 1 | -1;
  side: Side;
  sink: number;
  lift: number;
  moving: boolean;
  rest: RestPose | null;
  held: Held<PetState>;
  lead: Held<DirectorState> | null;
  flash: number;
  greet: boolean;
  plan: Step[];
  stepIndex: number;
  stepT: number;
  mode: string;
  fromX: number;
  fromY: number;
  hopMs: number;
  hopHeight: number;
  attachRef: string | null;
  attach: Rect | null;
  retired: boolean;
  landedAt: number;
  animT: number;
  gesture: GestureKind | null;
  gestureLeft: number;
  lastPointAt: number;
  leaveDelay: number;
  air: Air | null;
  landing: { t: number; floor: boolean } | null;
  hang: number;
  puff: number;
  whoosh: number;
}

function reducedMotion(): boolean {
  return document.documentElement.classList.contains("no-anim") || (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
}

export class PetEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private agents: readonly AgentView[] = [];
  private masterAgent: AgentView | null = null;
  private clockOffset = 0;
  private readonly actors = new Map<string, Actor>();
  private tiles = new Map<string, Rect>();
  private tileOrder: string[] = [];
  private cards = new Map<string, Rect>();
  private master: Rect | null = null;
  private snapshot: Map<string, AgentSnapshot> | null = null;
  private vw = 0;
  private vh = 0;
  private dpr = 1;
  private raf = 0;
  private timer = 0;
  private running = false;
  private still = false;
  private dirty = true;
  private lastGeom = 0;
  private lastFrame = 0;
  private startedAt = 0;
  private leaving: { t: number; done: () => void } | null = null;
  private readonly sprites = new Map<string, HTMLCanvasElement>();
  private readonly onDirty = () => {
    this.dirty = true;
    if (!this.still || !this.running || document.hidden || this.raf) return;
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = 0;
    this.raf = requestAnimationFrame((t) => this.tick(t));
  };
  private ledges: Ledge[] = [];
  private spots = new Map<string, Rect>();
  private els = new Map<string, HTMLElement>();
  private raw = new Map<string, Rect>();
  private laned = new Set<string>();
  private lane: { left: number; right: number } | null = null;
  private groups: Set<string> | null = null;
  private readonly groupBoxes = new Map<string, Rect | null>();
  private hotUntil = 0;
  private falls = 0;
  private grab: Grab | null = null;
  private swallow = false;
  /** Pointer of a feed drag (token or bowl) from down to up, whatever the feeder says at the end. */
  private feedPointer: number | null = null;
  private lastHover = 0;
  private feed: Feeder | null = null;
  private feedClosed: (() => void) | null = null;
  private fade = 1;
  private drawRaf = 0;
  private readonly onDown = (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary || this.leaving || this.grab || !this.running || document.documentElement.classList.contains("dragging")) return;
    if (this.feedPointer !== null && !this.feed?.busy()) this.endFeedDrag();
    if (this.feed?.down(e.clientX, e.clientY, e.pointerId)) {
      e.preventDefault();
      e.stopPropagation();
      this.swallow = true;
      this.feedPointer = e.pointerId;
      document.documentElement.classList.remove("pet-grab");
      document.documentElement.classList.add("pet-grabbing");
      if (this.still) this.onDirty();
      return;
    }
    if (this.still) return;
    const a = this.hit(e.clientX, e.clientY);
    if (!a) return;
    e.preventDefault();
    e.stopPropagation();
    this.swallow = true;
    this.grab = { id: a.id, pointer: e.pointerId, x: e.clientX, y: e.clientY, samples: [{ x: e.clientX, y: e.clientY, t: e.timeStamp }], swing: { angle: 0, omega: 0 } };
    a.air = { held: true, thrown: true, body: { x: e.clientX, y: e.clientY, vx: 0, vy: 0 }, angle: 0, spin: 0 };
    a.landing = null;
    a.hang = 0;
    a.gesture = null;
    a.rest = null;
    a.moving = false;
    a.sink = 0;
    a.lift = 0;
    a.side = "top";
    a.attachRef = null;
    a.attach = null;
    document.documentElement.classList.remove("pet-grab");
    document.documentElement.classList.add("pet-grabbing");
    this.canvas.dataset.grab = "held";
  };
  private readonly onMove = (e: PointerEvent) => {
    const g = this.grab;
    if (g) {
      if (e.pointerId !== g.pointer) return;
      g.x = e.clientX;
      g.y = e.clientY;
      g.samples.push({ x: e.clientX, y: e.clientY, t: e.timeStamp });
      if (g.samples.length > 16) g.samples.shift();
      e.preventDefault();
      return;
    }
    const feed = this.feed;
    if (feed?.busy()) {
      if (feed.move(e.clientX, e.clientY, e.pointerId)) {
        e.preventDefault();
        if (this.still) this.redraw();
      }
      return;
    }
    if (e.timeStamp - this.lastHover < HOVER_MS || this.leaving) return;
    this.lastHover = e.timeStamp;
    const over = feed?.hover(e.clientX, e.clientY) === true || (!this.still && this.hit(e.clientX, e.clientY) !== null);
    document.documentElement.classList.toggle("pet-grab", over);
  };
  private readonly onUp = (e: PointerEvent) => {
    const g = this.grab;
    if (!g || e.pointerId !== g.pointer) {
      // The feeder may have dropped the drag already (bowl closed meanwhile): still end ours.
      const fed = this.feed?.up(e.clientX, e.clientY, e.pointerId) === true;
      if (!fed && e.pointerId !== this.feedPointer) return;
      this.feedPointer = null;
      document.documentElement.classList.remove("pet-grabbing");
      if (this.still) this.onDirty();
      window.setTimeout(() => {
        if (this.feedPointer === null && !this.grab) this.swallow = false;
      }, 60);
      return;
    }
    g.samples.push({ x: e.clientX, y: e.clientY, t: e.timeStamp });
    this.release(e.timeStamp);
    window.setTimeout(() => {
      this.swallow = false;
    }, 60);
  };
  private readonly onClick = (e: MouseEvent) => {
    if (!this.swallow) return;
    this.swallow = false;
    e.preventDefault();
    e.stopPropagation();
  };
  private readonly onVisibility = () => {
    if (document.hidden) {
      this.pause();
      this.feed?.cancel();
      this.endFeedDrag();
    } else if (this.running) this.schedule();
  };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
  }

  setAgents(agents: readonly AgentView[], master: AgentView | null, clockOffset: number): void {
    this.agents = agents;
    this.masterAgent = master;
    this.clockOffset = clockOffset;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    window.addEventListener("resize", this.onDirty);
    window.addEventListener("scroll", this.onDirty, true);
    document.addEventListener("visibilitychange", this.onVisibility);
    document.addEventListener("pointerdown", this.onDown, true);
    document.addEventListener("pointermove", this.onMove, true);
    document.addEventListener("pointerup", this.onUp, true);
    document.addEventListener("pointercancel", this.onUp, true);
    document.addEventListener("click", this.onClick, true);
    this.lastFrame = performance.now();
    this.startedAt = this.lastFrame;
    if (!document.hidden) this.schedule();
  }

  stop(): void {
    this.running = false;
    this.leaving = null;
    this.pause();
    window.removeEventListener("resize", this.onDirty);
    window.removeEventListener("scroll", this.onDirty, true);
    document.removeEventListener("visibilitychange", this.onVisibility);
    document.removeEventListener("pointerdown", this.onDown, true);
    document.removeEventListener("pointermove", this.onMove, true);
    document.removeEventListener("pointerup", this.onUp, true);
    document.removeEventListener("pointercancel", this.onUp, true);
    document.removeEventListener("click", this.onClick, true);
    this.endFeed();
    this.drop();
    this.actors.clear();
    this.sprites.clear();
    this.ctx?.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  private hit(px: number, py: number): Actor | null {
    if (document.elementFromPoint(px, py)?.closest(CONTROLS)) return null;
    for (const a of this.actors.values()) {
      if (!a.visible || a.air || a.sink > a.h / 2) continue;
      if (this.lane && a.attachRef && this.laned.has(a.attachRef) && (px < this.lane.left || px > this.lane.right)) continue;
      const box = a.side === "top" ? { x: a.x, y: a.y + a.hang, w: a.w, h: a.h } : { x: a.x + (a.side === "left" ? a.h / 2 : -a.h / 2), y: a.y + a.w / 2, w: a.h, h: a.w };
      if (hitTest(px, py, box)) return a;
    }
    return null;
  }

  private release(now: number): void {
    const g = this.grab;
    this.grab = null;
    document.documentElement.classList.remove("pet-grabbing");
    if (!g) return;
    const a = this.actors.get(g.id);
    if (!a || !a.air) {
      delete this.canvas.dataset.grab;
      return;
    }
    const v = throwVelocity(g.samples, now);
    a.air = { held: false, thrown: true, body: { x: g.x, y: g.y + a.h * (1 - HANG), vx: v.vx, vy: v.vy }, angle: g.swing.angle, spin: g.swing.omega - v.vx / 400 };
    this.canvas.dataset.grab = "flying";
  }

  private drop(): void {
    this.grab = null;
    this.swallow = false;
    this.feedPointer = null;
    document.documentElement.classList.remove("pet-grab", "pet-grabbing");
    delete this.canvas.dataset.grab;
    for (const a of this.actors.values()) {
      if (a.air) a.visible = false;
      a.air = null;
      a.landing = null;
      a.hang = 0;
      a.puff = 0;
    }
  }

  private airborne(a: Actor, air: Air, dt: number): void {
    a.visible = true;
    a.moving = false;
    const g = this.grab;
    if (air.held) {
      if (!g || g.id !== a.id) {
        air.held = false;
        return;
      }
      g.swing = stepSwing(g.swing, throwVelocity(g.samples, performance.now()).vx, dt);
      air.angle = g.swing.angle;
      air.body = { x: g.x, y: g.y, vx: 0, vy: 0 };
      a.x = g.x;
      a.y = g.y + a.h;
      return;
    }
    const reach = a.h * HANG;
    const step = stepFlight(air.body, dt, { width: this.vw, floor: this.vh - reach }, this.ledges, air.thrown ? undefined : Number.POSITIVE_INFINITY);
    air.body = step.body;
    air.spin -= ((air.angle * 30 + air.spin * 4) * dt) / 1000;
    air.angle += (air.spin * dt) / 1000;
    if (Math.abs(air.body.vx) > 20) a.facing = air.body.vx > 0 ? 1 : -1;
    if (step.missed) a.whoosh = WHOOSH_MS;
    a.x = air.body.x;
    a.y = air.body.y + reach;
    const ledge = step.caught;
    if (!ledge) return;
    const floor = ledge.id === FLOOR;
    const half = a.w / 2;
    a.x = ledge.x2 - ledge.x1 > a.w ? Math.max(ledge.x1 + half, Math.min(ledge.x2 - half, air.body.x)) : (ledge.x1 + ledge.x2) / 2;
    a.y = floor ? this.vh : ledge.y;
    a.hang = floor ? 0 : reach;
    a.air = null;
    a.landing = { t: 0, floor };
    a.animT = 0;
    const home = this.rect(ledge.id);
    a.attachRef = home ? ledge.id : null;
    a.attach = home;
    if (air.thrown) this.canvas.dataset.grab = `caught:${ledge.id}`;
  }

  private land(a: Actor, landing: { t: number; floor: boolean }, dt: number): void {
    landing.t += dt;
    const reach = a.h * HANG;
    if (!landing.floor) {
      if (landing.t < DANGLE_MS) return;
      if (landing.t < DANGLE_MS + PULL_MS) {
        a.hang = reach * (1 - (landing.t - DANGLE_MS) / PULL_MS);
        return;
      }
    }
    a.hang = 0;
    a.landing = null;
    a.landedAt = performance.now();
    a.puff = PUFF_MS;
    a.plan = a.retired ? [{ kind: "stay", ms: REST_AFTER_FALL_MS, pose: "auto" }, { kind: "vanish" }] : [{ kind: "stay", ms: 3500, pose: "auto" }];
    a.stepIndex = 0;
    a.stepT = 0;
    a.mode = "";
    a.rest = null;
  }

  /* Opens or closes the bowl. onClosed runs when the bowl closes by itself (every Clawd is full). */
  setFeed(open: boolean, onClosed?: () => void): void {
    if (onClosed) this.feedClosed = onClosed;
    if (!open) {
      this.feed?.close();
      // A drag still in progress keeps swallowing until its pointerup ends it (see onUp).
      if (this.feedPointer === null) this.endFeedDrag();
      else document.documentElement.classList.remove("pet-grabbing");
    } else if (this.running && !this.leaving) {
      if (!this.feed) this.feed = new Feeder(this.feedHost());
      this.feed.open();
      for (const a of this.actors.values()) {
        const step = a.plan[a.stepIndex];
        if (!a.visible && !a.retired && step?.kind === "hidden") a.stepT = Math.max(a.stepT, step.ms - 300 - a.rng() * 600);
      }
    }
    this.onDirty();
  }

  private endFeedDrag(): void {
    this.feedPointer = null;
    document.documentElement.classList.remove("pet-grabbing");
    if (!this.grab) this.swallow = false;
  }

  private endFeed(): void {
    if (!this.feed) return;
    this.feed = null;
    for (const key of ["feed", "bowl", "fed", "token"]) delete this.canvas.dataset[key];
  }

  private feedHost(): FeedHost {
    return {
      pets: () => this.actors.values(),
      ledges: () => this.ledges,
      rect: (ref) => this.rect(ref),
      view: () => ({ w: this.vw, h: this.vh }),
      master: () => this.master,
      still: () => this.still,
      light: () => document.documentElement.classList.contains("theme-light"),
      ink: () => PALETTES[document.documentElement.classList.contains("theme-light") ? "light" : "dark"].text,
      now: () => performance.now(),
      home: (pet) => {
        const r = pet.master ? this.master : (this.tiles.get(pet.id) ?? null);
        if (!r) return null;
        return { x: r.left + r.width * (0.58 + (hashSeed(pet.id) % 100) / 400), y: r.top + TILE_INSET, ref: pet.master ? "master" : `tile:${pet.id}` };
      },
      release: (pet, rest) => {
        const a = this.actors.get(pet.id);
        if (!a) return;
        this.replan(a);
        if (rest && !a.retired) a.plan.unshift({ kind: "stay", ms: Math.round(6000 + a.rng() * 3000), pose: "sit" });
      },
      sprite: (key, grid, tint) => this.sprite(key, grid, tint),
      clip: (ref) => (this.lane && ref && this.laned.has(ref) ? this.lane : null),
      avoid: () => {
        const r = document.querySelector<HTMLElement>("header.header")?.getBoundingClientRect();
        return r && r.height > 0 ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
      },
      closed: () => this.feedClosed?.()
    };
  }

  private redraw(): void {
    if (this.drawRaf) return;
    this.drawRaf = requestAnimationFrame(() => {
      this.drawRaf = 0;
      this.draw();
    });
  }

  leave(done: () => void): void {
    this.endFeed();
    this.drop();
    if (!this.running || this.still || reducedMotion() || document.hidden) {
      done();
      return;
    }
    const shown = [...this.actors.values()].filter((a) => a.visible).sort((a, b) => Number(a.master) - Number(b.master) || a.x - b.x);
    if (shown.length === 0) {
      done();
      return;
    }
    const stagger = Math.min(LEAVE_STAGGER_MS, LEAVE_SPREAD_MS / shown.length);
    shown.forEach((a, i) => {
      a.leaveDelay = i * stagger;
      a.gesture = null;
      a.gestureLeft = 0;
    });
    this.leaving = { t: 0, done };
    this.canvas.dataset.leaving = "1";
  }

  cancelLeave(): void {
    if (!this.leaving) return;
    this.drop();
    this.leaving = null;
    delete this.canvas.dataset.leaving;
    for (const a of this.actors.values()) {
      a.gesture = null;
      a.gestureLeft = 0;
      if (!a.visible || a.sink > 0) {
        a.visible = false;
        a.sink = 0;
        a.greet = true;
        this.replan(a, this.firstPattern(a), false);
      }
    }
  }

  private pause(): void {
    if (this.drawRaf) cancelAnimationFrame(this.drawRaf);
    this.drawRaf = 0;
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this.timer) window.clearTimeout(this.timer);
    this.raf = 0;
    this.timer = 0;
  }

  private schedule(): void {
    this.pause();
    if (!this.running || document.hidden) return;
    if (this.still) {
      const wake = this.feed?.wake() ?? null;
      this.timer = window.setTimeout(() => this.tick(performance.now()), wake === null ? STILL_MS : Math.min(STILL_MS, wake));
    }
    else
      this.timer = window.setTimeout(() => {
        this.timer = 0;
        this.raf = requestAnimationFrame((t) => this.tick(t));
      }, 0);
  }

  private tick(t: number): void {
    this.raf = 0;
    this.timer = 0;
    const real = Math.max(0, Math.min(2000, t - this.lastFrame));
    const dt = Math.min(64, real);
    this.lastFrame = t;
    const due = this.still || t - this.lastGeom >= GEOM_MS;
    if (due) {
      this.lastGeom = t;
      this.still = reducedMotion();
    }
    const hot = t < this.hotUntil;
    const stirred = this.dirty || (!hot && !due && this.moved());
    if (stirred) this.hotUntil = t + HOT_MS;
    const tracked = due || hot || stirred;
    if (tracked) {
      this.dirty = false;
      this.measure(t);
    }
    if (due && !this.leaving) this.sync();
    const feed = this.leaving ? null : this.feed;
    feed?.update(this.still ? real : dt);
    if (this.leaving) {
      if (this.still || this.exit(dt)) {
        const done = this.leaving.done;
        this.leaving = null;
        delete this.canvas.dataset.leaving;
        for (const a of this.actors.values()) a.visible = false;
        this.draw();
        done();
        return;
      }
    } else if (this.still) {
      this.pose();
      feed?.settleStill();
    } else for (const a of this.actors.values()) this.advance(a, dt);
    this.draw();
    if (tracked) this.report();
    if (feed) {
      feed.report(this.canvas.dataset);
      if (feed.finished()) this.endFeed();
    }
    this.schedule();
  }

  private exit(dt: number): boolean {
    const leaving = this.leaving;
    if (!leaving) return true;
    leaving.t += dt;
    let left = 0;
    for (const a of this.actors.values()) {
      if (!a.visible) continue;
      left += 1;
      a.animT += dt;
      const t = leaving.t - a.leaveDelay;
      if (t < 0) continue;
      a.moving = false;
      a.lift = 0;
      a.rest = null;
      a.gesture = "bye";
      a.gestureLeft = 1000;
      if (t < LEAVE_WAVE_MS + (a.master ? 160 : 0)) continue;
      a.sink += (a.h * dt) / SINK_MS;
      if (a.sink >= a.h) a.visible = false;
    }
    return left === 0;
  }

  private activeGroups(): Set<string> | null {
    const doc = document as Document & { activeViewTransition?: unknown };
    if ("activeViewTransition" in doc && !doc.activeViewTransition) return null;
    if (typeof document.getAnimations !== "function") return null;
    const names = new Set<string>();
    for (const animation of document.getAnimations()) {
      const effect = animation.effect;
      const pseudo = effect instanceof KeyframeEffect ? effect.pseudoElement : null;
      if (pseudo && pseudo.startsWith(GROUP_PREFIX)) names.add(pseudo.slice(GROUP_PREFIX.length, -1));
    }
    return names.size > 0 ? names : null;
  }

  private groupBox(name: string): Rect | null {
    const hit = this.groupBoxes.get(name);
    if (hit !== undefined) return hit;
    const cs = getComputedStyle(document.documentElement, `${GROUP_PREFIX}${name})`);
    const at = parseTranslate(cs.transform);
    const width = Number.parseFloat(cs.width);
    const height = Number.parseFloat(cs.height);
    const box = at && width > 0 && height >= 0 ? { left: at.x, top: at.y, width, height } : null;
    this.groupBoxes.set(name, box);
    return box;
  }

  private box(el: Element): Rect {
    const r = el.getBoundingClientRect();
    const plain = { left: r.left, top: r.top, width: r.width, height: r.height };
    const groups = this.groups;
    if (!groups) return plain;
    const name = getComputedStyle(el).getPropertyValue("view-transition-name").trim();
    if (!name || name === "none" || !groups.has(name)) return plain;
    return this.groupBox(name) ?? plain;
  }

  private moved(): boolean {
    if (window.innerWidth !== this.vw || window.innerHeight !== this.vh) return true;
    for (const a of this.actors.values()) {
      if (a.air || a.landing) return true;
      if (!a.attachRef || !a.visible) continue;
      const el = this.els.get(a.attachRef);
      if (!el) continue;
      if (!el.isConnected) return true;
      const before = this.raw.get(a.attachRef);
      const r = el.getBoundingClientRect();
      if (!before || !sameBox(before, { left: r.left, top: r.top, width: r.width, height: r.height })) return true;
    }
    return false;
  }

  private track(ref: string, el: HTMLElement): void {
    const r = el.getBoundingClientRect();
    this.els.set(ref, el);
    this.raw.set(ref, { left: r.left, top: r.top, width: r.width, height: r.height });
  }

  private measure(t: number): void {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    if (vw !== this.vw || vh !== this.vh || dpr !== this.dpr) {
      this.vw = vw;
      this.vh = vh;
      this.dpr = dpr;
      this.canvas.width = Math.round(vw * dpr);
      this.canvas.height = Math.round(vh * dpr);
    }
    const before = this.els;
    const wasLaned = this.laned;
    const wasLane = this.lane;
    this.els = new Map();
    this.raw = new Map();
    this.groupBoxes.clear();
    this.groups = this.still ? null : this.activeGroups();
    if (this.groups) this.hotUntil = Math.max(this.hotUntil, t + HOT_MS);
    const tiles = new Map<string, Rect>();
    const laned = new Set<string>();
    const laneEl = document.querySelector<HTMLElement>('[data-testid="agent-lane"]');
    const laneRect = laneEl?.getBoundingClientRect() ?? null;
    const lane = laneRect && laneRect.width > 0 ? { left: laneRect.left, right: laneRect.right } : null;
    const tileEls = document.querySelectorAll<HTMLElement>('[data-testid="agent-tile"][data-agent-id]');
    for (let i = 0; i < tileEls.length && tiles.size < QUERY_LIMIT; i += 1) {
      const el = tileEls[i];
      const id = el?.dataset.agentId;
      if (!el || !id) continue;
      const r = this.box(el);
      if (r.width < 40 || r.left + r.width < 0 || r.left > vw) continue;
      const inLane = lane !== null && laneEl !== null && laneEl.contains(el);
      if (inLane && lane && (r.left + r.width <= lane.left + 1 || r.left >= lane.right - 1)) continue;
      tiles.set(id, r);
      this.track(`tile:${id}`, el);
      if (inLane) laned.add(`tile:${id}`);
    }
    const cards = new Map<string, Rect>();
    const cardEls = document.querySelectorAll<HTMLElement>('[data-testid="agent-strip"][data-agent-id]');
    const drawerEl = this.groups ? document.querySelector<HTMLElement>('[data-testid="strip-area"]') : null;
    let shiftX = 0;
    let shiftY = 0;
    if (drawerEl) {
      const live = drawerEl.getBoundingClientRect();
      const shown = this.box(drawerEl);
      shiftX = shown.left - live.left;
      shiftY = shown.top - live.top;
    }
    for (let i = 0; i < cardEls.length && cards.size < QUERY_LIMIT; i += 1) {
      const el = cardEls[i];
      const id = el?.dataset.agentId;
      const tab = el?.querySelector<HTMLElement>(".kcard-tab");
      if (!el || !id || !tab) continue;
      const live = tab.getBoundingClientRect();
      let dx = shiftX;
      let dy = shiftY;
      if (this.groups) {
        const own = el.getBoundingClientRect();
        const shown = this.box(el);
        if (shown.left !== own.left || shown.top !== own.top) {
          dx = shown.left - own.left;
          dy = shown.top - own.top;
        }
      }
      const r = { left: live.left + dx, top: live.top + dy, width: live.width, height: live.height };
      if (r.width < 20 || r.top > vh - 4 || r.top + r.height < 0 || r.left + r.width < 0 || r.left > vw) continue;
      cards.set(id, r);
      this.track(`card:${id}`, tab);
    }
    const masterEl = document.querySelector<HTMLElement>('[data-testid="master-tile"]');
    const m = masterEl ? this.box(masterEl) : null;
    this.master = m && m.width >= 20 ? m : null;
    if (masterEl && this.master) this.track("master", masterEl);
    const spots = new Map<string, Rect>();
    const ledges: Ledge[] = [];
    for (const [id, r] of tiles) {
      const ledge: Ledge = { id: `tile:${id}`, x1: r.left, x2: r.left + r.width, y: r.top + TILE_INSET };
      const cut = lane && laned.has(ledge.id) ? clipLedge(ledge, lane.left, lane.right) : ledge;
      if (cut) ledges.push(cut);
    }
    for (const [id, r] of cards) ledges.push({ id: `card:${id}`, x1: r.left, x2: r.left + r.width, y: r.top });
    if (this.master) ledges.push({ id: "master", x1: this.master.left, x2: this.master.left + this.master.width, y: this.master.top + TILE_INSET });
    const headerEl = document.querySelector<HTMLElement>("header.header");
    const header = headerEl?.getBoundingClientRect();
    if (headerEl && header && header.height > 0) {
      ledges.push({ id: "header", x1: 0, x2: vw, y: header.bottom });
      spots.set("header", { left: 0, top: header.bottom, width: vw, height: 0 });
      this.track("header", headerEl);
    }
    const dockEls = document.querySelectorAll<HTMLElement>('[data-testid="dock-tab"], [data-testid="task-tab"]');
    for (let i = 0; i < dockEls.length && i < 16; i += 1) {
      const el = dockEls[i];
      if (!el) continue;
      const r = this.box(el);
      if (r.width <= 0 || r.top > vh || r.top + r.height < 0) continue;
      const key = `dock:${el.dataset.agentId ?? i}`;
      if (spots.has(key)) continue;
      ledges.push({ id: key, x1: r.left, x2: r.left + r.width, y: r.top });
      spots.set(key, { left: r.left, top: r.top, width: r.width, height: 0 });
      this.track(key, el);
    }
    this.ledges = ledges;
    this.spots = spots;
    this.tiles = tiles;
    this.cards = cards;
    this.laned = laned;
    this.lane = lane;
    this.tileOrder = [...tiles.entries()].sort((a, b) => a[1].left - b[1].left).map(([id]) => id);
    for (const a of this.actors.values()) {
      if (!a.attachRef || a.air) continue;
      const r = this.rect(a.attachRef);
      if (!r) {
        const ref = a.attachRef;
        const gone = before.get(ref)?.isConnected !== true;
        a.landing = null;
        a.hang = 0;
        a.attachRef = null;
        a.attach = null;
        const hiddenByLane = wasLane !== null && wasLaned.has(ref) && (a.x < wasLane.left || a.x > wasLane.right);
        if (gone && !hiddenByLane && a.visible && a.sink < a.h / 2 && !this.still && !this.leaving) {
          this.fall(a);
          continue;
        }
        a.visible = false;
        a.plan = [];
        a.stepIndex = 0;
        continue;
      }
      const from = a.attach;
      a.attach = r;
      if (!from || sameBox(from, r, 0)) continue;
      const next = carry({ x: a.x, y: a.y }, from, r);
      const dx = next.x - a.x;
      const dy = next.y - a.y;
      a.x = next.x;
      a.y = next.y;
      a.fromX += dx;
      a.fromY += dy;
    }
  }

  private fall(a: Actor): void {
    a.air = { held: false, thrown: false, body: dropBody({ x: a.x, y: a.y - a.lift }, a.h * HANG), angle: 0, spin: (a.rng() - 0.5) * 2 };
    a.side = "top";
    a.sink = 0;
    a.lift = 0;
    a.rest = null;
    a.gesture = null;
    a.gestureLeft = 0;
    a.moving = false;
    a.plan = [];
    a.stepIndex = 0;
    a.stepT = 0;
    a.mode = "";
    this.falls += 1;
    this.canvas.dataset.falls = String(this.falls);
  }

  private report(): void {
    let perch = "";
    for (const a of this.actors.values()) {
      if (!a.visible || a.air || !a.attachRef || !a.attach) continue;
      const settled = a.side === "top" && a.sink <= 0 && a.lift <= 0 && !a.landing && a.mode !== "hop" ? 1 : 0;
      perch += `${perch ? ";" : ""}${a.attachRef},${(a.x - a.attach.left).toFixed(1)},${(a.y - a.attach.top).toFixed(1)},${a.x.toFixed(1)},${a.y.toFixed(1)},${settled}`;
    }
    if (this.canvas.dataset.perch !== perch) this.canvas.dataset.perch = perch;
  }

  private firstPattern(a: Actor): Pattern | undefined {
    if (a.master) return undefined;
    return a.mood.state === "happy" ? "celebrate" : undefined;
  }

  private create(id: string, master: boolean, mood: PetMood, tint: Tint): Actor {
    const rng = mulberry32(hashSeed(id) ^ (Date.now() & 0xffff));
    const scale = master ? MASTER_SCALE : PET_SCALE;
    const a: Actor = {
      id,
      master,
      director: null,
      scale,
      w: SPRITE_W * scale,
      h: SPRITE_H * scale,
      tint,
      rng,
      mood,
      x: 0,
      y: 0,
      visible: false,
      facing: master || rng() < 0.5 ? 1 : -1,
      side: "top",
      sink: 0,
      lift: 0,
      moving: false,
      rest: null,
      held: { state: mood.state, since: performance.now() - MIN_HOLD_MS },
      lead: null,
      flash: 0,
      greet: performance.now() - this.startedAt < HELLO_WINDOW_MS,
      plan: [],
      stepIndex: 0,
      stepT: 0,
      mode: "",
      fromX: 0,
      fromY: 0,
      hopMs: 0,
      hopHeight: 0,
      attachRef: null,
      attach: null,
      retired: false,
      landedAt: 0,
      animT: rng() * 2000,
      gesture: null,
      gestureLeft: 0,
      lastPointAt: 0,
      leaveDelay: 0,
      air: null,
      landing: null,
      hang: 0,
      puff: 0,
      whoosh: 0
    };
    this.actors.set(id, a);
    this.replan(a, this.firstPattern(a), false);
    a.plan.unshift({ kind: "hidden", ms: Math.round(rng() * 1200) });
    return a;
  }

  private sync(): void {
    const now = Date.now() + this.clockOffset;
    const palette = PALETTES[document.documentElement.classList.contains("theme-light") ? "light" : "dark"];
    const ink = palette.text;
    const coat = PALETTES.dark;
    const wanted = new Map<string, AgentView>();
    const byId = new Map<string, AgentView>();
    for (const agent of this.agents) if (agent.role === "agent" && agent.kind !== "task") byId.set(agent.id, agent);
    const masterAgent = this.master ? this.masterAgent : null;
    const room = MAX_PETS - (masterAgent ? 1 : 0);
    for (const id of petIdsFor(this.tileOrder, this.agents, room)) {
      const agent = byId.get(id);
      if (agent) wanted.set(id, agent);
    }
    for (const [id, a] of [...this.actors]) {
      if (wanted.has(id) || id === masterAgent?.id) {
        a.retired = false;
        continue;
      }
      if (!a.visible || this.still || !byId.has(id)) this.actors.delete(id);
      else if (!a.retired && !a.air && !a.landing) {
        a.retired = true;
        a.plan = performance.now() - a.landedAt < REST_AFTER_FALL_MS ? [{ kind: "stay", ms: REST_AFTER_FALL_MS, pose: "auto" }, { kind: "vanish" }] : [{ kind: "vanish" }];
        a.stepIndex = 0;
        a.stepT = 0;
        a.mode = "";
        a.rest = null;
        a.moving = false;
        a.lift = 0;
        a.greet = false;
        const wave = a.side === "top" && a.sink <= 0 && a.plan.length === 1;
        a.gesture = wave ? "bye" : null;
        a.gestureLeft = wave ? FAREWELL_MS : 0;
        if (wave) a.animT = 0;
      }
    }
    const events = this.snapshot ? directorEvents(this.snapshot, [...byId.values()]) : [];
    const snapshot = new Map<string, AgentSnapshot>();
    for (const agent of byId.values()) snapshot.set(agent.id, { status: agent.status, toolCount: agent.toolCount });
    this.snapshot = snapshot;
    const t = performance.now();
    let running = 0;
    let waiting = 0;
    let rate = 0;
    for (const agent of byId.values()) {
      if (agent.status === "running") running += 1;
      else if (agent.status === "waiting" || agent.status === "queued") waiting += 1;
    }
    for (const [id, agent] of wanted) {
      const fresh = petMoodFor(agent, now);
      if (agent.status === "running") rate += fresh.linesPerMinute;
      const body = coat[`a${agentColorIndex(agent.order)}` as "a1"];
      const a = this.actors.get(id);
      if (!a) {
        this.create(id, false, fresh, { body, ink });
        continue;
      }
      const prev = a.held.state;
      a.held = settle(a.held, fresh.state, t);
      a.mood = a.held.state === fresh.state ? fresh : { ...fresh, state: a.held.state, tool: a.held.state === "working" ? a.mood.tool : null };
      if (a.tint.body !== body || a.tint.ink !== ink) a.tint = { body, ink };
      if (prev !== a.held.state) {
        if (a.held.state === "happy") this.replan(a, "celebrate");
        else this.transition(a);
      }
    }
    for (const event of events) {
      if (event.kind !== "point") continue;
      const a = this.actors.get(event.agentId);
      if (a && toolStartEmote(a.mood.state)) a.flash = FLASH_MS;
    }
    if (masterAgent) {
      const lead = directorMoodFor(masterAgent, running, waiting, rate, now);
      const body = coat.accent;
      let a = this.actors.get(masterAgent.id);
      if (!a) {
        const mood: PetMood = { state: directorPetState(lead.state), tool: null, intensity: lead.intensity, linesPerMinute: 0 };
        a = this.create(masterAgent.id, true, mood, { body, ink });
        a.director = lead.state;
        a.lead = { state: lead.state, since: t - MIN_HOLD_MS };
      } else {
        const was = a.director;
        a.lead = settle(a.lead ?? { state: lead.state, since: t }, lead.state, t);
        a.director = a.lead.state;
        a.mood = { state: directorPetState(a.lead.state), tool: null, intensity: lead.intensity, linesPerMinute: 0 };
        if (a.tint.body !== body || a.tint.ink !== ink) a.tint = { body, ink };
        if (was !== a.director) this.transition(a);
      }
      const event = strongestEvent(events);
      if (event && a.visible && a.side === "top" && a.director !== "sleeping" && (event.kind !== "point" || (a.gesture === null && t - a.lastPointAt > POINT_GAP_MS))) {
        a.gesture = event.kind;
        a.gestureLeft = GESTURE_MS[event.kind];
        a.animT = 0;
        if (event.kind === "point") a.lastPointAt = t;
        const target = this.tiles.get(event.agentId) ?? this.cards.get(event.agentId);
        a.facing = target && target.left + target.width / 2 < a.x ? -1 : 1;
      }
    }
    if (this.grab && !this.actors.has(this.grab.id)) this.release(performance.now());
    let spots = "";
    for (const a of this.actors.values()) if (a.visible && !a.air && !a.landing && a.side === "top" && a.sink <= 0 && a.lift <= 0) spots += `${spots ? ";" : ""}${Math.round(a.x)},${Math.round(a.y - a.h / 2)}`;
    if (this.canvas.dataset.spots !== spots) this.canvas.dataset.spots = spots;
    let ids = "";
    for (const a of this.actors.values()) if (!a.master) ids += `${ids ? "," : ""}${a.id}`;
    if (this.canvas.dataset.ids !== ids) this.canvas.dataset.ids = ids;
    const count = String(this.actors.size);
    if (this.canvas.dataset.pets !== count) this.canvas.dataset.pets = count;
    const mode = this.still ? "still" : "anim";
    if (this.canvas.dataset.mode !== mode) this.canvas.dataset.mode = mode;
    const lead = masterAgent ? "1" : "0";
    if (this.canvas.dataset.master !== lead) this.canvas.dataset.master = lead;
  }

  private rect(ref: string): Rect | null {
    if (ref === SCREEN) return { left: 0, top: 0, width: this.vw, height: this.vh };
    if (ref === FLOOR) return { left: 0, top: this.vh, width: this.vw, height: 0 };
    const spot = this.spots.get(ref);
    if (spot) return spot;
    if (ref === "master") return this.master;
    if (ref.startsWith("tile:")) return this.tiles.get(ref.slice(5)) ?? null;
    if (ref.startsWith("card:")) return this.cards.get(ref.slice(5)) ?? null;
    if (ref.startsWith("pet:")) {
      const other = this.actors.get(ref.slice(4));
      return other && other.visible && other.side === "top" ? { left: other.x, top: other.y, width: 0, height: 0 } : null;
    }
    return null;
  }

  private resolve(a: Actor, at: Anchor): { x: number; y: number } | null {
    const r = this.rect(at.ref);
    const xr = at.xRef ? this.rect(at.xRef) : r;
    if (!r || !xr) return null;
    if (at.ref.startsWith("tile:") || at.ref.startsWith("card:") || at.ref === "master" || at.ref === SCREEN) {
      a.attachRef = at.ref;
      a.attach = r;
    }
    return { x: xr.left + xr.width * at.fx + (at.dx ?? 0), y: r.top + r.height * at.fy + (at.dy ?? 0) };
  }

  private refsFor(a: Actor): PlanRefs | null {
    if (a.master) {
      if (!this.master) return null;
      const refs: PlanRefs = { home: "master", homeInset: TILE_INSET, director: true };
      const pick = this.tileOrder[Math.floor(a.rng() * this.tileOrder.length)];
      if (pick) refs.neighbour = `tile:${pick}`;
      return refs;
    }
    if (!this.tiles.has(a.id)) return null;
    const refs: PlanRefs = { home: `tile:${a.id}`, homeInset: TILE_INSET };
    const index = this.tileOrder.indexOf(a.id);
    if (index >= 0) {
      const near = [this.tileOrder[index - 1], this.tileOrder[index + 1]].filter((x): x is string => x !== undefined);
      const pick = near[Math.floor(a.rng() * near.length)];
      if (pick) refs.neighbour = `tile:${pick}`;
    }
    if (this.cards.size > 0) {
      const ids = [...this.cards.keys()];
      const pick = ids[Math.floor(a.rng() * ids.length)];
      if (pick) refs.card = `card:${pick}`;
    }
    const agent = this.agents.find((x) => x.id === a.id);
    const parent = agent?.parentId;
    const lead = this.masterAgent ? this.actors.get(this.masterAgent.id) : undefined;
    if (parent && parent !== a.id && this.actors.get(parent)?.visible) refs.parent = `pet:${parent}`;
    else if (lead?.visible && lead.side === "top") refs.parent = `pet:${lead.id}`;
    else if (this.master) refs.parent = "master";
    const others = [...this.actors.values()].filter((o) => o.id !== a.id && !o.master && o.visible && o.side === "top" && this.tiles.has(o.id));
    const other = others[Math.floor(a.rng() * others.length)];
    if (other) refs.other = other.id;
    return refs;
  }

  private transition(a: Actor): void {
    this.replan(a);
    if (a.visible) a.plan.unshift({ kind: "pause", ms: TRANSITION_MS });
  }

  private replan(a: Actor, forced?: Pattern, gaps = true): void {
    const refs = this.refsFor(a);
    a.stepIndex = 0;
    a.stepT = 0;
    a.mode = "";
    a.rest = null;
    a.moving = false;
    a.lift = 0;
    if (a.retired) {
      if (a.visible && !a.air && !this.still) a.plan = [{ kind: "vanish" }];
      else {
        a.visible = false;
        a.plan = [{ kind: "hidden", ms: 1000 }];
      }
      return;
    }
    if (!refs) {
      if (a.visible && a.side === "top" && !a.air && !this.still) {
        a.plan = [{ kind: "vanish" }, { kind: "hidden", ms: 1000 }];
        return;
      }
      a.visible = false;
      a.plan = [{ kind: "hidden", ms: 1000 }];
      return;
    }
    a.plan = nextPlan(a.rng, a.mood, refs, forced, gaps).steps;
  }

  private advance(a: Actor, dt: number): void {
    a.animT += dt;
    if (a.flash > 0) a.flash -= dt;
    if (a.puff > 0) a.puff -= dt;
    if (a.whoosh > 0) a.whoosh -= dt;
    if (a.air) {
      this.airborne(a, a.air, dt);
      return;
    }
    if (a.landing) {
      this.land(a, a.landing, dt);
      return;
    }
    if (a.greet && a.visible && a.sink <= 0 && !a.gesture && a.side === "top") {
      a.greet = false;
      a.gesture = "hello";
      a.gestureLeft = HELLO_MS;
    }
    if (a.gesture) {
      a.gestureLeft -= dt;
      if (a.gestureLeft > 0 && a.visible) {
        a.moving = false;
        return;
      }
      a.gesture = null;
    }
    if (this.feed?.drive(a, dt)) return;
    let left = dt;
    for (let guard = 0; guard < 4; guard += 1) {
      const step = a.plan[a.stepIndex];
      if (!step) {
        this.replan(a);
        return;
      }
      const result = this.run(a, step, left);
      if (result === "busy") return;
      if (result === "abort") {
        const shown = a.visible && a.sink < a.h;
        if (!shown) a.visible = false;
        this.replan(a);
        if (shown && a.plan[0]?.kind !== "vanish") a.plan.unshift({ kind: "vanish" });
        return;
      }
      a.stepIndex += 1;
      a.stepT = 0;
      a.mode = "";
      a.moving = false;
      a.lift = 0;
      left = 0;
    }
  }

  private toward(a: Actor, x: number, y: number, speed: number, dt: number): boolean {
    const dx = x - a.x;
    const dy = y - a.y;
    const dist = Math.hypot(dx, dy);
    const reach = (speed * dt) / 1000;
    const along = a.side === "top" ? dx : a.side === "left" ? dy : -dy;
    if (Math.abs(along) > 0.5) a.facing = along > 0 ? 1 : -1;
    if (dist <= Math.max(reach, 0.75)) {
      a.x = x;
      a.y = y;
      return true;
    }
    a.x += (dx / dist) * reach;
    a.y += (dy / dist) * reach;
    return false;
  }

  private hop(a: Actor, x: number, y: number): boolean {
    const t = Math.min(1, a.stepT / Math.max(1, a.hopMs));
    a.x = a.fromX + (x - a.fromX) * t;
    a.y = a.fromY + (y - a.fromY) * t;
    a.lift = 4 * a.hopHeight * t * (1 - t);
    if (Math.abs(x - a.fromX) > 1) a.facing = x > a.fromX ? 1 : -1;
    if (t < 1) return false;
    a.lift = 0;
    return true;
  }

  private run(a: Actor, step: Step, dt: number): "done" | "busy" | "abort" {
    const first = a.mode === "";
    a.stepT += dt;
    const pace = paceFor(a.mood);
    switch (step.kind) {
      case "hidden": {
        a.visible = false;
        a.mode = "wait";
        return a.stepT >= step.ms ? "done" : "busy";
      }
      case "stay": {
        if (first || !a.rest) a.rest = pickRest(a.rng, a.mood.state, step.pose, a.director);
        a.mode = "wait";
        if (a.stepT < step.ms) return "busy";
        a.rest = null;
        return "done";
      }
      case "pause": {
        a.rest = null;
        a.mode = "wait";
        return a.stepT >= step.ms ? "done" : "busy";
      }
      case "vanish": {
        if (!a.visible) return "done";
        a.mode = "sink";
        a.sink += (a.h * dt) / SINK_MS;
        if (a.sink < a.h) return "busy";
        a.visible = false;
        return "done";
      }
      case "appear": {
        const side = step.at.side ?? "top";
        const target = this.resolve(a, step.at);
        if (!target) return "abort";
        if (first) {
          if (!a.visible) a.mode = "place";
          else {
            const dist = Math.hypot(target.x - a.x, target.y - a.y);
            if (a.side === side && dist < 3 && step.depth === 0) {
              a.sink = 0;
              return "done";
            }
            a.mode = a.side === side && side === "top" && Math.abs(target.y - a.y) <= 6 && dist < 700 && step.depth === 0 ? "walk" : "sink";
          }
        }
        if (a.mode === "walk") {
          a.moving = true;
          a.sink = 0;
          return this.toward(a, target.x, target.y, WALK_SPEED * pace.speed, dt) ? "done" : "busy";
        }
        if (a.mode === "sink") {
          a.sink += (a.h * dt) / SINK_MS;
          if (a.sink < a.h) return "busy";
          a.mode = "place";
        }
        if (a.mode === "place") {
          a.x = target.x;
          a.y = target.y;
          a.side = side;
          a.sink = a.h;
          a.visible = true;
          a.mode = "pop";
          return "busy";
        }
        a.x = target.x;
        a.y = target.y;
        const floor = a.h * step.depth;
        a.sink = Math.max(floor, a.sink - (a.h * dt) / SINK_MS);
        return a.sink <= floor ? "done" : "busy";
      }
      case "move": {
        const target = this.resolve(a, step.to);
        if (!target || !a.visible) return "abort";
        const side = step.to.side ?? "top";
        if (first) {
          a.side = side;
          a.sink = 0;
          const rise = Math.abs(target.y - a.y);
          if (step.gait === "walk" && side === "top" && rise > 6) {
            a.mode = "hop";
            a.fromX = a.x;
            a.fromY = a.y;
            a.hopMs = Math.max(380, Math.min(950, Math.hypot(target.x - a.x, rise) * 5));
            a.hopHeight = 14 + rise * 0.12;
          } else a.mode = "go";
        }
        a.moving = true;
        if (a.mode === "hop") return this.hop(a, target.x, target.y) ? "done" : "busy";
        const factor = step.gait === "run" ? 3.6 : step.gait === "dash" ? 2.4 : step.gait === "climb" ? 0.6 : 1;
        return this.toward(a, target.x, target.y, WALK_SPEED * pace.speed * factor, dt) ? "done" : "busy";
      }
      case "jump": {
        const target = this.resolve(a, step.to);
        if (!target || !a.visible) return "abort";
        if (first) {
          a.mode = "hop";
          a.fromX = a.x;
          a.fromY = a.y;
          a.hopMs = step.ms;
          a.hopHeight = step.height;
          a.side = step.to.side ?? "top";
          a.sink = 0;
        }
        a.moving = true;
        return this.hop(a, target.x, target.y) ? "done" : "busy";
      }
      case "follow": {
        const other = this.actors.get(step.target);
        if (!other || !other.visible || other.side !== "top" || !a.visible) return "done";
        a.mode = "go";
        a.side = "top";
        a.attachRef = other.attachRef;
        a.attach = other.attach;
        const gap = other.x >= a.x ? -(a.w / 2 + other.w / 2 + 2) : a.w / 2 + other.w / 2 + 2;
        a.y += (other.y - a.y) * Math.min(1, dt / 160);
        const close = Math.abs(other.x + gap - a.x) < 3;
        a.moving = !close;
        if (!close) this.toward(a, other.x + gap, a.y, WALK_SPEED * 3 * Math.max(0.9, pace.speed), dt);
        else a.facing = gap < 0 ? 1 : -1;
        return a.stepT >= step.ms ? "done" : "busy";
      }
    }
  }

  private pose(): void {
    for (const a of this.actors.values()) {
      const home = a.master ? this.master : (this.tiles.get(a.id) ?? null);
      a.visible = home !== null;
      if (!home) continue;
      const fx = 0.58 + (hashSeed(a.id) % 100) / 400;
      a.x = home.left + home.width * fx;
      a.y = home.top + TILE_INSET;
      a.side = "top";
      a.sink = 0;
      a.lift = 0;
      a.moving = false;
      a.rest = pickRest(mulberry32(hashSeed(a.id)), a.mood.state, "auto", a.director);
      a.flash = 0;
      a.air = null;
      a.landing = null;
      a.hang = 0;
      a.puff = 0;
      a.greet = false;
      a.animT = 0;
      a.gesture = null;
      a.attachRef = null;
      a.attach = null;
      a.plan = [];
      a.stepIndex = 0;
    }
  }

  private sprite(key: string, grid: Grid, tint: Tint): HTMLCanvasElement {
    const full = `${key}|${tint.body}|${tint.ink}`;
    const hit = this.sprites.get(full);
    if (hit) return hit;
    const c = document.createElement("canvas");
    c.width = grid[0]?.length ?? 1;
    c.height = grid.length;
    const g = c.getContext("2d");
    if (g) {
      const colors = colorsFor(tint);
      for (let y = 0; y < grid.length; y += 1) {
        const row = grid[y] ?? "";
        for (let x = 0; x < row.length; x += 1) {
          const color = colors[row[x] ?? "."];
          if (!color) continue;
          g.fillStyle = color;
          g.fillRect(x, y, 1, 1);
        }
      }
    }
    if (this.sprites.size > 900) this.sprites.clear();
    this.sprites.set(full, c);
    return c;
  }

  private effect(ctx: CanvasRenderingContext2D, id: EffectId, tint: Tint, x: number, y: number, alpha: number, scale: number): void {
    const img = this.sprite(`fx:${id}`, EFFECTS[id], tint);
    ctx.globalAlpha = this.fade * Math.max(0, Math.min(1, alpha));
    ctx.drawImage(img, Math.round(x), Math.round(y), img.width * scale, img.height * scale);
    ctx.globalAlpha = this.fade;
  }

  private animFor(a: Actor): AnimId {
    if (a.air) return "held";
    if (a.landing) return "dangle";
    if (a.gesture === "bye") return a.master ? "bow" : "waving";
    if (a.gesture === "hello") return "waving";
    if (a.gesture) return a.gesture;
    if (a.moving) return a.mood.state === "error" ? "error" : "walk";
    return a.rest ? REST_ANIM[a.rest] : "idle";
  }

  private draw(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.vw, this.vh);
    ctx.imageSmoothingEnabled = false;
    let shown = 0;
    const lane = this.lane;
    const feed = this.feed;
    feed?.paintBehind(ctx);
    for (const a of this.actors.values()) {
      if (!a.visible) continue;
      shown += 1;
      this.fade = feed ? feed.alpha(a) : 1;
      if (this.fade <= 0) continue;
      ctx.globalAlpha = this.fade;
      const clipped = lane !== null && !a.air && a.attachRef !== null && this.laned.has(a.attachRef);
      if (clipped && lane) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(lane.left, 0, lane.right - lane.left, this.vh);
        ctx.clip();
      }
      this.paint(ctx, a);
      if (clipped) ctx.restore();
      this.fade = 1;
      ctx.globalAlpha = 1;
    }
    feed?.paintFront(ctx);
    const visible = String(shown);
    if (this.canvas.dataset.visible !== visible) this.canvas.dataset.visible = visible;
  }

  private paint(ctx: CanvasRenderingContext2D, a: Actor): void {
    const fed = this.feed?.frame(a) ?? null;
    const anim = fed ? "idle" : this.animFor(a);
    const pace = paceFor(a.mood);
    const slow = anim === "idle" || anim === "sit" || anim === "thinking" || anim === "sleeping" || anim === "tapping" || anim === "watch" || anim === "yawn" || anim === "lean" || anim === "scratch" || anim === "slump";
    const gesture = a.gesture !== null;
    const frameMs = gesture ? 170 : a.moving ? Math.max(90, pace.frameMs * 0.7) : slow ? 320 : anim === "conduct" ? Math.max(150, pace.frameMs) : pace.frameMs;
    const frames = fed ? FEED_FRAMES[fed.anim] : PET_FRAMES[anim];
    const beat = Math.floor(a.animT / frameMs);
    const index = fed ? fed.index : anim === "bow" || anim === "dispatch" ? Math.min(frames.length - 1, beat) : beat % frames.length;
    const grid = frames[index] ?? frames[0];
    if (!grid) return;
    const img = this.sprite(fed ? `feed:${fed.anim}:${index}` : `${anim}:${index}`, grid, a.tint);
    const s = a.scale;
    const air = a.air;
    const x = Math.round(a.x);
    const y = Math.round(a.y + a.hang);
    const ox = -a.w / 2;
    const oy = air ? Math.round(air.held ? 0 : -a.h * (1 - HANG)) : Math.round(-a.h + a.sink - a.lift);
    ctx.save();
    if (air) {
      ctx.translate(Math.round(air.body.x), Math.round(air.body.y));
      ctx.rotate(air.angle);
    } else {
      ctx.translate(x, y);
      if (a.side === "left") ctx.rotate(Math.PI / 2);
      else if (a.side === "right") ctx.rotate(-Math.PI / 2);
      ctx.beginPath();
      ctx.rect(-a.w * 1.5, -a.h - 80, a.w * 3, a.h + 80);
      ctx.clip();
    }
    ctx.scale(a.facing, 1);
    ctx.drawImage(img, ox, oy, a.w, a.h);
    const poseSpec = POSES[fed ? feedPose(fed.anim, index) : (ANIM_SPEC[anim][index]?.[0] ?? "stand")];
    const hand = poseSpec.armRight === null ? null : poseSpec.armRight + poseSpec.drop;
    const held = (id: PropId, gx: number, gy: number) => {
      const pimg = this.sprite(`prop:${id}`, PROPS[id], a.tint);
      ctx.drawImage(pimg, ox + gx * s, oy + gy * s, pimg.width * s, pimg.height * s);
    };
    if (hand !== null && a.side === "top" && !fed) {
      if (air && a.master) held("batonUp", 16, hand - 3);
      if (air && a.whoosh > 0) {
        const dash = this.sprite("fx:dash", EFFECTS.dash, a.tint);
        ctx.globalAlpha = a.whoosh / WHOOSH_MS;
        ctx.drawImage(dash, ox + 2 * s, oy - 3 * s, dash.width * s, dash.height * s);
        ctx.drawImage(dash, ox + 13 * s, oy - 5 * s, dash.width * s, dash.height * s);
        ctx.globalAlpha = 1;
      }
      if (anim === "conduct" || anim === "dispatch") {
        if (hand < 4) held("batonUp", 16, hand - 3);
        else held("batonFlat", 17, hand + 1);
      } else if (anim === "point") held("batonFlat", 17 + (beat % 2), hand + 1);
      else if (a.rest === "watch") held("watch", 16, hand + 1);
      else if (a.rest === "clipboard" || (a.rest === "tool" && a.mood.tool)) {
        const prop: PropId = a.rest === "clipboard" ? "clipboard" : TOOL_PROP[a.mood.tool ?? "other"];
        held(prop, 16, hand + 2 - Math.round(PROPS[prop].length / 2) - (beat % 2));
      }
      if (anim === "dispatch" || anim === "point") {
        const dash = this.sprite("fx:dash", EFFECTS.dash, a.tint);
        for (let i = 0; i < 3; i += 1) {
          const travel = (a.animT / 55 + i * 5) % 15;
          ctx.globalAlpha = 1 - travel / 15;
          ctx.drawImage(dash, ox + (23 + travel) * s, oy + (hand + 1) * s, dash.width * s, dash.height * s);
        }
        ctx.globalAlpha = 1;
      }
    }
    ctx.restore();
    if (a.puff > 0 && !air) {
      const p = a.puff / PUFF_MS;
      for (const dir of [-1, 1]) this.effect(ctx, "dot", a.tint, x + dir * (a.w / 2 + (1 - p) * 10) - s, y - 2 * s - (1 - p) * 5, p, s);
    }
    if (air || a.landing || a.side !== "top" || a.sink > 3) return;
    const top = y - a.h - a.lift;
    this.feed?.paintOver(ctx, a, x, y);
    if (fed) {
      if (a.flash > 0 && !a.gesture && this.feed) {
        this.feed.guard(ctx);
        this.effect(ctx, "bang", a.tint, x - s, top - 11 * (s / 2), Math.min(1, a.flash / 250), s);
        ctx.restore();
      }
      return;
    }
    const t = a.animT;
    const f = s / 2;
    const emote = a.gesture || a.moving ? null : emoteFor(a.mood.state, a.rest);
    if (emote === "zzz") {
      for (let i = 0; i < 3; i += 1) {
        const phase = (t / 2400 + i / 3) % 1;
        this.effect(ctx, "zed", a.tint, x + (8 + phase * 12) * f, top + (10 - phase * 18) * f, 1 - phase, phase > 0.5 ? s : s / 2);
      }
    } else if (emote === "dots") {
      const count = Math.floor(t / 420) % 4;
      for (let i = 0; i < count; i += 1) this.effect(ctx, "dot", a.tint, x + (10 + i * 5) * f, top + (2 - i * 5) * f, 1, (2 + i) * f);
    } else if (emote === "question") {
      this.effect(ctx, "question", a.tint, x + 12 * f, top - (8 + (Math.floor(t / 500) % 2)) * f, 1, s);
    } else if (emote === "stars") {
      for (let i = 0; i < 2; i += 1) {
        const angle = t / 240 + i * Math.PI;
        this.effect(ctx, "star", a.tint, x - 1 + Math.cos(angle) * 13 * f, top + (1 + Math.sin(angle) * 3) * f, 1, s);
      }
    } else if (emote === "spark" || anim === "applaud") {
      if (beat % 2 === 0) this.effect(ctx, "spark", a.tint, x - 24 * f, top - 2 * f, 1, s);
      else this.effect(ctx, "spark", a.tint, x + 18 * f, top - 6 * f, 1, s);
    } else if (anim === "conduct") {
      const note = (t / 900) % 1;
      this.effect(ctx, "dot", a.tint, x + a.facing * (20 + note * 10) * f, top - note * 12 * f, 1 - note, s);
    }
    if (a.flash > 0 && !a.gesture) this.effect(ctx, "bang", a.tint, x - 2 * f, top - 11 * f, Math.min(1, a.flash / 250), s);
  }
}
