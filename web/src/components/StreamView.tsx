import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { StreamLine } from "../../../shared/protocol";
import { stripToolPrefix } from "../format";
import { useT } from "../i18n";
import { splitRows, tokenize, toolStates, type HighlightMode, type ToolState } from "../highlight";

function Tokens({ text, mode }: { text: string; mode: HighlightMode }) {
  const tokens = tokenize(text, mode);
  return (
    <>
      {tokens.map((t, i) =>
        t.kind === "plain" ? (
          t.text
        ) : (
          <span key={i} className={`tk tk-${t.kind}`}>
            {t.text}
          </span>
        )
      )}
    </>
  );
}

const TODO_MARK = { "todo-open": "☐ ", "todo-done": "☒ " } as const;

function Rows({ text }: { text: string }) {
  const rows = splitRows(text);
  return (
    <>
      {rows.map((row, i) => (
        <span key={i} className={`row row-${row.kind}`}>
          {row.kind === "todo-open" || row.kind === "todo-done" ? <span className="row-gutter">{TODO_MARK[row.kind]}</span> : null}
          {row.gutter ? <span className="row-gutter">{row.gutter}</span> : null}
          {row.kind === "hunk" ? row.text : <Tokens text={row.text} mode="output" />}
        </span>
      ))}
    </>
  );
}

export const LineRow = memo(function LineRow({ line, fresh, state }: { line: StreamLine; fresh: boolean; state: ToolState | undefined }) {
  const cls = `ln ln-${line.kind}${fresh ? " ln-fresh" : ""}`;
  switch (line.kind) {
    case "tool": {
      const name = line.tool ?? "Tool";
      const rest = stripToolPrefix(name, line.text);
      return (
        <div className={`${cls} tool-${state ?? "done"}${name === "Bash" ? " tool-bash" : ""}`}>
          <span className="ln-mark">⏺ </span>
          <span className="ln-name" translate="no">
            {name}
          </span>
          {rest ? (
            <>
              <span className="ln-paren">(</span>
              <span className="ln-args">{name === "Bash" ? rest : <Tokens text={rest} mode="prose" />}</span>
              <span className="ln-paren">)</span>
            </>
          ) : null}
        </div>
      );
    }
    case "result":
      return (
        <div className={cls}>
          <span className="ln-mark">{"  ⎿  "}</span>
          <span className="ln-body">
            <Rows text={line.text} />
          </span>
        </div>
      );
    case "error":
      return (
        <div className={cls}>
          <span className="ln-mark">{"  ⎿  "}</span>
          <span className="ln-body">
            <Tokens text={line.text} mode="prose" />
          </span>
        </div>
      );
    case "user":
      return (
        <div className={cls}>
          <span className="ln-mark">{"> "}</span>
          {line.text}
        </div>
      );
    case "system":
      return <div className={cls}>{line.text}</div>;
    default:
      return (
        <div className={cls}>
          <span className="ln-mark">⏺ </span>
          <Tokens text={line.text} mode="prose" />
        </div>
      );
  }
});

interface Props {
  lines: StreamLine[];
  maxLines: number;
  emptyText?: string;
  active?: boolean;
}

export function StreamView({ lines, maxLines, emptyText, active = false }: Props) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const seen = useRef(-1);
  const baseSeq = useRef<number | null>(null);
  const lastTop = useRef(0);
  const [away, setAway] = useState(false);
  const visible = lines.length > maxLines ? lines.slice(lines.length - maxLines) : lines;
  const lastSeq = visible.length > 0 ? (visible[visible.length - 1]?.seq ?? -1) : -1;
  if (baseSeq.current === null) baseSeq.current = lastSeq;
  const firstSeq = visible[0]?.seq ?? -1;
  const states = useMemo(() => toolStates(visible, active), [firstSeq, lastSeq, visible.length, active]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !stick.current) return;
    el.scrollTop = el.scrollHeight;
    seen.current = lastSeq;
    const raf = requestAnimationFrame(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [lastSeq, maxLines]);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    if (innerRef.current) ro.observe(innerRef.current);
    return () => ro.disconnect();
  }, []);

  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    if (!near && el.scrollTop >= lastTop.current && stick.current) {
      lastTop.current = el.scrollTop;
      el.scrollTop = el.scrollHeight;
      return;
    }
    lastTop.current = el.scrollTop;
    stick.current = near;
    if (near) seen.current = lastSeq;
    setAway(!near);
  };

  const jump = () => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    stick.current = true;
    seen.current = lastSeq;
    setAway(false);
  };

  const showJump = away && lastSeq > seen.current;
  const base = baseSeq.current ?? -1;

  return (
    <div className="stream-wrap">
      <div className="stream" ref={ref} onScroll={onScroll} tabIndex={0} role="log" aria-label={t("stream.label")}>
        <div className="stream-inner" ref={innerRef}>
          {visible.length === 0 && emptyText ? <div className="ln ln-system">{emptyText}</div> : null}
          {visible.map((line, i) => (
            <LineRow key={line.seq} line={line} fresh={line.seq > base} state={states.get(i)} />
          ))}
        </div>
      </div>
      {showJump ? (
        <button type="button" className="jump-btn" onClick={jump}>
          {t("stream.jump")}
        </button>
      ) : null}
    </div>
  );
}
