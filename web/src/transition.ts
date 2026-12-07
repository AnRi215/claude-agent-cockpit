import { flushSync } from "react-dom";
import { ENTER_MS, MOVE_MS } from "./layout";

export function motionOff(): boolean {
  return document.documentElement.classList.contains("no-anim") || (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
}

export function withTransition(update: () => void): void {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (motionOff() || typeof doc.startViewTransition !== "function") {
    update();
    return;
  }
  doc.startViewTransition(() => flushSync(update));
}

const TILE = '[data-testid="agent-tile"][data-agent-id]';
const GROUPS = '[data-testid="agent-lane"], [data-testid="pinned-group"]';
const EASE = "cubic-bezier(0.2, 0, 0, 1)";

interface Before {
  left: number;
  top: number;
  pinned: boolean;
  lifted: boolean;
}

interface Snapshot {
  scope: string;
  tiles: Map<string, Before>;
  ids: Set<string>;
}

let pending: Snapshot | null = null;
let currentScope = "";
let scopeSince = 0;
const SCOPE_REST_MS = 1200;
let depth = 0;
const running = new Map<HTMLElement, Animation>();
const entering = new Map<HTMLElement, Animation>();
const UNSEEN_MS = 34;
const settling = new WeakMap<HTMLElement, number>();

function arrangedIds(): Set<string> {
  const ids = new Set<string>();
  for (const el of document.querySelectorAll<HTMLElement>(GROUPS)) {
    for (const id of (el.dataset["order"] ?? "").split(",")) if (id) ids.add(id);
  }
  return ids;
}

export function captureMotion(): void {
  if (pending || motionOff() || currentScope === "" || performance.now() - scopeSince < SCOPE_REST_MS) return;
  const tiles = new Map<string, Before>();
  for (const el of document.querySelectorAll<HTMLElement>(TILE)) {
    const entrance = entering.get(el);
    if (entrance && Number(entrance.currentTime ?? 0) < UNSEEN_MS) continue;
    const rect = el.getBoundingClientRect();
    tiles.set(el.dataset["agentId"] ?? "", { left: rect.left, top: rect.top, pinned: el.dataset["pinned"] === "true", lifted: el.classList.contains("tile-lifted") });
  }
  pending = { scope: currentScope, tiles, ids: arrangedIds() };
}

function track(el: HTMLElement, animation: Animation, into: Map<HTMLElement, Animation> = running): void {
  into.set(el, animation);
  const done = () => {
    if (into.get(el) === animation) into.delete(el);
  };
  animation.addEventListener("finish", done);
  animation.addEventListener("cancel", done);
}

function settle(group: HTMLElement | null): void {
  if (!group || group.scrollWidth > group.clientWidth + 1) return;
  clearTimeout(settling.get(group));
  group.classList.add("is-settling");
  settling.set(
    group,
    window.setTimeout(() => group.classList.remove("is-settling"), MOVE_MS + 40)
  );
}

export function playMotion(scope?: string): void {
  const snap = pending;
  pending = null;
  if (scope !== undefined && scope !== currentScope) {
    currentScope = scope;
    scopeSince = performance.now();
  }
  if (motionOff()) {
    for (const animation of [...running.values(), ...entering.values()]) animation.cancel();
    return;
  }
  if (!snap || snap.scope === "" || snap.scope !== currentScope) return;
  const tiles = [...document.querySelectorAll<HTMLElement>(TILE)];
  for (const el of tiles) running.get(el)?.cancel();
  for (const [el, animation] of [...running, ...entering]) if (!el.isConnected) animation.cancel();
  const moves: Array<{ el: HTMLElement; dx: number; dy: number; raised: boolean }> = [];
  const enters: HTMLElement[] = [];
  for (const el of tiles) {
    const id = el.dataset["agentId"] ?? "";
    const before = snap.tiles.get(id);
    if (!before) {
      if (!snap.ids.has(id)) enters.push(el);
      continue;
    }
    const rect = el.getBoundingClientRect();
    const dx = before.left - rect.left;
    const dy = before.top - rect.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
    const pinned = el.dataset["pinned"] === "true";
    const raised = before.lifted || before.pinned !== pinned;
    if (raised && pinned) settle(el.closest<HTMLElement>('[data-testid="pinned-group"]'));
    moves.push({ el, dx, dy, raised });
  }
  for (const { el, dx, dy, raised } of moves) {
    const z = raised ? { zIndex: 3 } : {};
    track(el, el.animate([{ transform: `translate(${dx}px, ${dy}px)`, ...z }, { transform: "translate(0px, 0px)", ...z }], { duration: MOVE_MS, easing: EASE }));
  }
  for (const el of enters) {
    track(el, el.animate([{ clipPath: "inset(0 0 100% 0)", opacity: 0.35 }, { clipPath: "inset(0 0 0 0)", opacity: 1 }], { duration: ENTER_MS, easing: EASE }), entering);
  }
}

export function withMotion(update: () => void): void {
  if (depth > 0 || motionOff()) {
    update();
    return;
  }
  depth += 1;
  captureMotion();
  try {
    flushSync(update);
  } finally {
    depth -= 1;
  }
  playMotion();
}
