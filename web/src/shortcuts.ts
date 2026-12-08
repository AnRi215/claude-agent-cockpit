import type { TextKey } from "./i18n";

export type ShortcutAction = "onlyActive" | "collapseAll" | "toggleMaster" | "noAnim" | "light" | "cycleView" | "export" | "fullscreen" | "help";

export interface Shortcut {
  keys: readonly string[];
  action: ShortcutAction;
  label: TextKey;
}

export const SHORTCUTS: readonly Shortcut[] = [
  { keys: ["a"], action: "onlyActive", label: "key.onlyActive" },
  { keys: ["z"], action: "collapseAll", label: "key.collapseAll" },
  { keys: ["1"], action: "toggleMaster", label: "key.toggleMaster" },
  { keys: ["m"], action: "noAnim", label: "key.noAnim" },
  { keys: ["c"], action: "light", label: "key.light" },
  { keys: ["v"], action: "cycleView", label: "key.view" },
  { keys: ["e"], action: "export", label: "key.export" },
  { keys: ["f"], action: "fullscreen", label: "key.fullscreen" },
  { keys: ["h", "?"], action: "help", label: "key.help" }
];

export interface KeyHint {
  keys: string | { text: TextKey };
  label: TextKey;
}

export const OTHER_KEYS: readonly KeyHint[] = [
  { keys: "p", label: "key.pets" },
  { keys: "y", label: "key.feed" },
  { keys: "Esc", label: "key.close" },
  { keys: "← →", label: "key.row" },
  { keys: { text: "key.pageKeys" }, label: "key.page" },
  { keys: "Alt ← →", label: "key.move" }
];

export function shortcutAction(key: string): ShortcutAction | null {
  const k = key.length === 1 ? key.toLowerCase() : key;
  return SHORTCUTS.find((s) => s.keys.includes(k))?.action ?? null;
}

export function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("select, input, textarea, [contenteditable]") !== null;
}
