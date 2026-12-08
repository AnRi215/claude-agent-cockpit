export type ThemeName = "dark" | "light";

export interface Palette {
  bg: string;
  panel: string;
  panel2: string;
  cardHover: string;
  line: string;
  lineStrong: string;
  hover: string;
  text: string;
  dim: string;
  accent: string;
  run: string;
  wait: string;
  queued: string;
  done: string;
  fail: string;
  unk: string;
  bash: string;
  path: string;
  num: string;
  code: string;
  actionBg: string;
  failBg: string;
  diffAddBg: string;
  diffAddText: string;
  diffDelBg: string;
  diffDelText: string;
  chipInk: string;
  quotaOk: string;
  quotaWarn: string;
  quotaHot: string;
  a1: string;
  a2: string;
  a3: string;
  a4: string;
  a5: string;
  a6: string;
  a7: string;
  a8: string;
}

export const AGENT_COLOR_COUNT = 8;

export const PALETTES: Record<ThemeName, Palette> = {
  dark: {
    bg: "#161514",
    panel: "#1f1e1c",
    panel2: "#2a2926",
    cardHover: "#31302c",
    line: "#45433d",
    lineStrong: "#6b6860",
    hover: "#2a2926",
    text: "#f0eee6",
    dim: "#a6a398",
    accent: "#e2866a",
    run: "#e2866a",
    wait: "#e8b85a",
    queued: "#a6a398",
    done: "#4eba65",
    fail: "#ff6b80",
    unk: "#b1b9f9",
    bash: "#fd5db1",
    path: "#6cc7d9",
    num: "#c8a6f5",
    code: "#b1b9f9",
    actionBg: "#2b211d",
    failBg: "#2a1a1d",
    diffAddBg: "#225c2b",
    diffAddText: "#e6f6e8",
    diffDelBg: "#7a2936",
    diffDelText: "#ffe3e7",
    chipInk: "#161514",
    quotaOk: "#4eba65",
    quotaWarn: "#f59e3d",
    quotaHot: "#ff6b80",
    a1: "#b8c26a",
    a2: "#7aa9ff",
    a3: "#5dcf7a",
    a4: "#e3c04d",
    a5: "#c39bff",
    a6: "#8fd0b0",
    a7: "#ff84c2",
    a8: "#4fd3e6"
  },
  light: {
    bg: "#faf9f5",
    panel: "#ffffff",
    panel2: "#efede4",
    cardHover: "#e7e5db",
    line: "#cfccc0",
    lineStrong: "#8f8c80",
    hover: "#e8e5d9",
    text: "#141413",
    dim: "#5a5954",
    accent: "#a24c31",
    run: "#a24c31",
    wait: "#7d5a12",
    queued: "#5a5954",
    done: "#236a2c",
    fail: "#ab2b3f",
    unk: "#4455c7",
    bash: "#b0005f",
    path: "#0b6478",
    num: "#7421c0",
    code: "#4455c7",
    actionBg: "#f8ebe4",
    failBg: "#fbe9ec",
    diffAddBg: "#69db7c",
    diffAddText: "#0c2a11",
    diffDelBg: "#ffa8b4",
    diffDelText: "#42090f",
    chipInk: "#ffffff",
    quotaOk: "#236a2c",
    quotaWarn: "#9a4a00",
    quotaHot: "#ab2b3f",
    a1: "#56600a",
    a2: "#1d4ed8",
    a3: "#166534",
    a4: "#745200",
    a5: "#7421c0",
    a6: "#0e6f5c",
    a7: "#a8175a",
    a8: "#0b6478"
  }
};

type Key = keyof Palette;

const SURFACES: Key[] = ["bg", "panel", "panel2", "cardHover"];
const INK: Key[] = ["text", "dim", "accent", "run", "wait", "queued", "done", "fail", "unk", "bash", "path", "num", "code", "quotaOk", "quotaWarn", "quotaHot"];
const AGENTS: Key[] = ["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"];

export const TEXT_BG_PAIRS: ReadonlyArray<readonly [Key, Key]> = [
  ...[...INK, ...AGENTS].flatMap((t) => SURFACES.map((b) => [t, b] as const)),
  ...AGENTS.map((a) => ["chipInk", a] as const),
  ["chipInk", "accent"],
  ["chipInk", "done"],
  ["chipInk", "fail"],
  ["text", "hover"],
  ["dim", "hover"],
  ["accent", "hover"],
  ["accent", "actionBg"],
  ["text", "actionBg"],
  ["dim", "actionBg"],
  ["fail", "failBg"],
  ["text", "failBg"],
  ["dim", "failBg"],
  ["diffAddText", "diffAddBg"],
  ["diffDelText", "diffDelBg"]
];

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export type ColorMode = "auto" | "dark" | "light";

const MODE_KEY = "cockpit.colorMode";
const LIGHT_QUERY = "(prefers-color-scheme: light)";
export const COLOR_MODES: readonly ColorMode[] = ["auto", "dark", "light"];

export function loadColorMode(): ColorMode {
  try {
    const stored = localStorage.getItem(MODE_KEY);
    return stored === "dark" || stored === "light" ? stored : "auto";
  } catch {
    return "auto";
  }
}

export function saveColorMode(mode: ColorMode): void {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    return;
  }
}

export function nextColorMode(mode: ColorMode): ColorMode {
  return COLOR_MODES[(COLOR_MODES.indexOf(mode) + 1) % COLOR_MODES.length] ?? "auto";
}

export function systemTheme(): ThemeName {
  try {
    return window.matchMedia(LIGHT_QUERY).matches ? "light" : "dark";
  } catch {
    return "dark";
  }
}

export function resolveTheme(mode: ColorMode, system: ThemeName = systemTheme()): ThemeName {
  return mode === "auto" ? system : mode;
}

export function watchSystemTheme(onChange: (theme: ThemeName) => void): () => void {
  let query: MediaQueryList;
  try {
    query = window.matchMedia(LIGHT_QUERY);
  } catch {
    return () => undefined;
  }
  const listener = () => onChange(query.matches ? "light" : "dark");
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

export function applyTheme(name: ThemeName): void {
  const root = document.documentElement;
  for (const [key, value] of Object.entries(PALETTES[name])) {
    root.style.setProperty(`--${key.replace(/([a-z])([A-Z0-9])/g, (_, a: string, b: string) => `${a}-${b.toLowerCase()}`)}`, value);
  }
  root.style.setProperty("color-scheme", name);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", PALETTES[name].bg);
  root.classList.toggle("theme-light", name === "light");
}
