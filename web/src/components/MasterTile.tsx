import { useLayoutEffect, useRef } from "react";
import type { AgentView, SessionSummary } from "../../../shared/protocol";
import { STATUS_INFO, shortModel } from "../format";
import { useT } from "../i18n";
import { ENTER_MS, MASTER_WIDE_MS, isActiveStatus } from "../layout";
import { motionOff } from "../transition";
import { ActionRow } from "./ActionRow";
import { RoleChip, StatusLine } from "./StatusBadge";
import { StreamView } from "./StreamView";
import { UsageAmount } from "./Usage";

const EASE = "cubic-bezier(0.2, 0, 0, 1)";

interface Props {
  master: AgentView | null;
  summary: SessionSummary | null;
  width: number;
  flash?: boolean;
  minimized?: boolean;
  wide?: boolean;
  glide?: boolean;
  onToggle?: () => void;
}

export function MasterTile({ master, summary, width, flash = false, minimized = false, wide = false, glide = false, onToggle }: Props) {
  const t = useT();
  const status = master?.status ?? summary?.masterStatus ?? "unknown";
  const elRef = useRef<HTMLElement>(null);
  const mounted = useRef(false);
  const refocus = useRef(false);

  useLayoutEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    const el = elRef.current;
    if (!el) return;
    if (refocus.current) el.querySelector<HTMLElement>("[data-master-toggle]")?.focus();
    refocus.current = false;
    if (motionOff()) return;
    const options = { duration: ENTER_MS, easing: EASE };
    if (minimized) for (const part of el.querySelectorAll<HTMLElement>(".rail-btn > *")) part.animate([{ opacity: 0 }, { opacity: 1 }], options);
    else el.animate([{ clipPath: "inset(0 100% 0 0)", opacity: 0.35 }, { clipPath: "inset(0 0 0 0)", opacity: 1 }], options);
  }, [minimized]);

  const shown = useRef({ wide, width });
  useLayoutEffect(() => {
    const was = shown.current;
    shown.current = { wide, width };
    const el = elRef.current;
    if (!el || was.wide === wide || minimized || !glide || motionOff()) return;
    el.animate([{ width: `${was.width}px` }, { width: `${width}px` }], { duration: MASTER_WIDE_MS, easing: EASE });
  });

  const toggle = () => {
    refocus.current = elRef.current?.contains(document.activeElement) ?? false;
    onToggle?.();
  };

  if (minimized) {
    const info = STATUS_INFO[status];
    return (
      <section ref={elRef} className={`master master-rail rail-${status}${flash ? " rail-moved" : ""}`} data-testid="master-tile" data-minimized="true" data-status={status} aria-label="Master" style={{ width }}>
        <button type="button" className="rail-btn" data-testid="master-restore" data-master-toggle="" aria-expanded={false} aria-label={t("master.restore", { label: info.label })} title={t("master.restoreTitle", { label: info.label })} onClick={toggle}>
          <span className="rail-glyph" aria-hidden="true">
            {info.icon}
          </span>
          <span className="chip" translate="no">
            MASTER
          </span>
          <span className="rail-title" translate="no">
            {summary?.projectName ?? ""}
          </span>
        </button>
      </section>
    );
  }

  return (
    <section ref={elRef} className={`tile master tile-${status}${flash ? " tile-moved" : ""}`} data-testid="master-tile" data-minimized="false" data-wide={wide} data-status={status} aria-label="Master" style={{ width }}>
      <div className="tile-top">
        <div className="tile-head">
          <div className="tile-line1">
            <RoleChip role="MASTER" />
            <span className="tile-title" title={summary?.projectName ?? ""} translate="no">
              {summary?.projectName ?? "—"}
            </span>
            <span className="rule" aria-hidden="true" />
          </div>
          <div className="tile-sub">
            {master?.model ? <span className="sub-part">{shortModel(master.model)}</span> : null}
            {master?.model ? (
              <span className="dot" aria-hidden="true">
                ·
              </span>
            ) : null}
            {master ? <span className="sub-part">{t("master.toolCalls", { n: master.toolCount })}</span> : null}
            {master ? <UsageAmount usage={master.usage} className="sub-usage-master" /> : null}
          </div>
        </div>
        {onToggle ? (
          <div className="tile-ctl">
            <button type="button" className="ctl-btn master-min" data-testid="master-minimize" data-master-toggle="" aria-expanded={true} aria-label={t("master.minimize")} title={t("master.minimizeTitle")} onClick={toggle}>
              <span aria-hidden="true">[—]</span>
            </button>
          </div>
        ) : null}
      </div>
      <ActionRow action={master?.currentAction} />
      <StreamView lines={master?.lines ?? []} maxLines={400} emptyText={t("common.noOutput")} active={isActiveStatus(status)} />
      <StatusLine status={status} />
    </section>
  );
}
