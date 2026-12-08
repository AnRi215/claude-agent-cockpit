import { Fragment, memo } from "react";
import type { AgentView } from "../../../shared/protocol";
import { agentColorIndex, displayAgentType, roleFor, shortModel } from "../format";
import { useT } from "../i18n";
import { TILE_MAX_LINES, isActiveStatus } from "../layout";
import { ActionRow } from "./ActionRow";
import { PinIcon } from "./PinIcon";
import { Runtime } from "./Runtime";
import { RoleChip, StatusLine } from "./StatusBadge";
import { StreamView } from "./StreamView";
import { UsageAmount } from "./Usage";

interface Props {
  agent: AgentView;
  pinned: boolean;
  expanded: boolean;
  leaving: boolean;
  offset: number;
  width: number;
  left?: number;
  top?: string;
  height?: string;
  shift?: string;
  lifted?: boolean;
  flash?: boolean;
  onTogglePin: (id: string) => void;
  onClose: (id: string) => void;
  onMinimize: (id: string) => void;
}

export function transitionName(id: string): string {
  return `tile-${id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
}

export const AgentTile = memo(function AgentTile({ agent, pinned, expanded, leaving, offset, width, left, top, height, shift, lifted = false, flash = false, onTogglePin, onClose, onMinimize }: Props) {
  const t = useT();
  const active = isActiveStatus(agent.status);
  const sub = [displayAgentType(agent.agentType), shortModel(agent.model), agent.workflowPhase].filter(Boolean);
  const pinLabel = pinned ? t("tile.unpin") : t("tile.pin");
  const style: React.CSSProperties = { width };
  if (left !== undefined) style.left = left;
  if (top !== undefined && height !== undefined) {
    style.top = top;
    style.height = height;
    style.bottom = "auto";
  }
  if (shift) style.transform = shift;
  return (
    <section
      className={`tile tile-${agent.status} ag-${agentColorIndex(agent.order)}${pinned ? " tile-pinned" : ""}${leaving ? " tile-leaving" : ""}${lifted ? " tile-lifted" : ""}${flash ? " tile-moved" : ""}${agent.lines.length === 0 ? " tile-fresh" : ""}`}
      style={style}
      tabIndex={pinned ? 0 : undefined}
      aria-keyshortcuts={pinned ? "Alt+ArrowLeft Alt+ArrowRight" : undefined}
      data-testid="agent-tile"
      data-agent-id={agent.id}
      data-status={agent.status}
      data-pinned={pinned}
      aria-label={agent.title}
    >
      <div className="tile-top">
        <div className="tile-head">
          <div className="tile-line1">
            <span className="tile-grip" data-testid="tile-grip" title={`${agent.title}\n${pinned ? t("tile.gripPinned") : t("tile.gripLane")}`}>
              <RoleChip role={roleFor(agent)} />
              {pinned ? (
                <span className="pin-mark">
                  <PinIcon pinned />
                </span>
              ) : null}
              <span className="tile-title">{agent.title}</span>
            </span>
            <span className="rule" aria-hidden="true" />
          </div>
          <div className="tile-sub">
            {sub.map((part, i) => (
              <Fragment key={i}>
                {i > 0 ? (
                  <span className="dot" aria-hidden="true">
                    ·
                  </span>
                ) : null}
                <span className="sub-part">{part}</span>
              </Fragment>
            ))}
            <UsageAmount usage={agent.usage} />
            <span className="sub-part sub-time">
              <Runtime agent={agent} offset={offset} />
            </span>
          </div>
        </div>
        <div className="tile-ctl">
          <button
            type="button"
            className={`ctl-btn pin-btn${pinned ? " pin-on" : ""}`}
            aria-pressed={pinned}
            aria-label={pinLabel}
            title={pinned ? t("tile.unpinTitle") : t("tile.pinTitle")}
            onClick={() => onTogglePin(agent.id)}
          >
            <span aria-hidden="true">[</span>
            <PinIcon pinned={pinned} />
            <span aria-hidden="true">]</span>
          </button>
          {active ? (
            <button type="button" className="ctl-btn ctl-min" aria-label={t("tile.minimize")} title={t("tile.minimizeTitle")} onClick={() => onMinimize(agent.id)}>
              <span aria-hidden="true">[—]</span>
            </button>
          ) : null}
          {!active && !pinned ? (
            <button type="button" className="ctl-btn ctl-close" aria-label={t("common.close")} title={t("tile.closeTitle")} onClick={() => onClose(agent.id)}>
              <span aria-hidden="true">[×]</span>
            </button>
          ) : null}
        </div>
      </div>
      {active ? <ActionRow action={agent.currentAction} /> : <div className="tile-action tile-action-idle">{t("tile.finished")}</div>}
      <StreamView lines={agent.lines} maxLines={TILE_MAX_LINES} emptyText={t("common.noOutput")} active={active} />
      <StatusLine status={agent.status} />
    </section>
  );
});
