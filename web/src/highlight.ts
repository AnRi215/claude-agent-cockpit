export type TokenKind = "plain" | "path" | "url" | "num" | "ok" | "bad" | "warn" | "code";

export interface Token {
  kind: TokenKind;
  text: string;
}

export type HighlightMode = "prose" | "output";

const URL = String.raw`https?:\/\/[^\s<>"')\]]+`;
const CODE = "`[^`\\n]{1,200}`";
const EXT = "tsx?|jsx?|mjs|cjs|json|jsonl|md|css|html?|py|rs|go|sql|ya?ml|toml|sh|txt|lock|log|svg|png";
const PATH = String.raw`(?:~|\.{1,2})?\/?(?:[\w@.-]+\/)+[\w@.-]*\w(?::\d+(?::\d+)?)?|[\w@-][\w@.-]*\.(?:${EXT})\b(?::\d+(?::\d+)?)?`;
const ZERO = String.raw`\b(?:0|no|keine) (?:errors?|failed|failures?|fehler|warnings?)\b`;
const OK = String.raw`\b(?:passed|passing|success(?:ful(?:ly)?)?|succeeded|ok|done|bestanden|erfolgreich)\b`;
const BAD = String.raw`\b(?:failed|failing|failures?|errors?|fehler|fehlgeschlagen|exception|denied|fatal|killed)\b`;
const WARN = String.raw`\b(?:warnings?|warn|skipped|deprecated|todo|fixme)\b`;
const NUM = String.raw`(?<![\w.#/-])\d+(?:[.,:]\d+)*(?:%|ms|s|kB|MB|GB)?(?![\w/-])`;

const PROSE_RE = new RegExp(`(?<url>${URL})|(?<code>${CODE})|(?<path>${PATH})`, "g");
const OUTPUT_RE = new RegExp(`(?<url>${URL})|(?<code>${CODE})|(?<zero>${ZERO})|(?<path>${PATH})|(?<ok>${OK})|(?<bad>${BAD})|(?<warn>${WARN})|(?<num>${NUM})`, "gi");

const MAX_HIGHLIGHT = 4000;

function kindOf(groups: Record<string, string | undefined>): TokenKind {
  if (groups["url"] !== undefined) return "url";
  if (groups["code"] !== undefined) return "code";
  if (groups["zero"] !== undefined) return "ok";
  if (groups["path"] !== undefined) return "path";
  if (groups["ok"] !== undefined) return "ok";
  if (groups["bad"] !== undefined) return "bad";
  if (groups["warn"] !== undefined) return "warn";
  return "num";
}

export function tokenize(text: string, mode: HighlightMode = "output"): Token[] {
  if (text.length === 0) return [];
  if (text.length > MAX_HIGHLIGHT) return [{ kind: "plain", text }];
  const out: Token[] = [];
  const re = mode === "prose" ? PROSE_RE : OUTPUT_RE;
  re.lastIndex = 0;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    if (m[0].length === 0) continue;
    if (at > last) out.push({ kind: "plain", text: text.slice(last, at) });
    out.push({ kind: kindOf(m.groups ?? {}), text: m[0] });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ kind: "plain", text: text.slice(last) });
  return out;
}

export type RowKind = "plain" | "add" | "del" | "hunk" | "todo-open" | "todo-done";

export interface Row {
  kind: RowKind;
  gutter: string;
  text: string;
}

const NUMBERED_DIFF = /^(\s*\d+\s+)([+-])(\s.*|)$/;
const NUMBERED = /^(\s*\d+(?:\t|→|\s{2,}|\s*[│|]\s?))(.*)$/;
const TODO = /^\s*(?:[-*]\s+)?\[( |x|X)\]\s+(.*)$/;
const TODO_GLYPH = /^\s*([☐☒☑✓✔])\s+(.*)$/;

export function isDiffBlock(lines: readonly string[]): boolean {
  let plus = false;
  let minus = false;
  for (const l of lines) {
    if (l.startsWith("@@") || l.startsWith("+++ ") || l.startsWith("--- ")) return true;
    if (/^\+(?!\+)/.test(l)) plus = true;
    else if (/^-(?![-\s])/.test(l) || /^-\s{2,}/.test(l)) minus = true;
  }
  return plus && minus;
}

export function splitRows(text: string): Row[] {
  const lines = text.split("\n");
  const diff = isDiffBlock(lines);
  return lines.map((line): Row => {
    const nd = NUMBERED_DIFF.exec(line);
    if (nd) return { kind: nd[2] === "+" ? "add" : "del", gutter: `${nd[1] ?? ""}${nd[2] ?? ""}`, text: nd[3] ?? "" };
    const todo = TODO.exec(line);
    if (todo) return { kind: todo[1] === " " ? "todo-open" : "todo-done", gutter: "", text: todo[2] ?? "" };
    const glyph = TODO_GLYPH.exec(line);
    if (glyph) return { kind: glyph[1] === "☐" ? "todo-open" : "todo-done", gutter: "", text: glyph[2] ?? "" };
    if (diff) {
      if (line.startsWith("@@")) return { kind: "hunk", gutter: "", text: line };
      if (line.startsWith("+++ ") || line.startsWith("--- ")) return { kind: "hunk", gutter: "", text: line };
      if (line.startsWith("+")) return { kind: "add", gutter: "+", text: line.slice(1) };
      if (line.startsWith("-")) return { kind: "del", gutter: "-", text: line.slice(1) };
    }
    const num = NUMBERED.exec(line);
    if (num) return { kind: "plain", gutter: num[1] ?? "", text: num[2] ?? "" };
    return { kind: "plain", gutter: "", text: line };
  });
}

export type ToolState = "done" | "error" | "active";

export interface LineLike {
  kind: string;
}

export function toolStates(lines: readonly LineLike[], agentActive: boolean): Map<number, ToolState> {
  const out = new Map<number, ToolState>();
  let pending: number[] = [];
  const settle = (state: ToolState) => {
    for (const i of pending) out.set(i, state);
    pending = [];
  };
  lines.forEach((line, i) => {
    if (line.kind === "tool") pending.push(i);
    else if (line.kind === "error") settle("error");
    else if (line.kind === "result") settle("done");
    else if (line.kind === "text" || line.kind === "user") settle("done");
  });
  settle(agentActive ? "active" : "done");
  return out;
}
