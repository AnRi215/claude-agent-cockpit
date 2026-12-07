import type { AgentStatus } from "../../../shared/protocol";
import { STATUS_INFO, type RoleLabel } from "../format";
import { useT } from "../i18n";

export function RoleChip({ role }: { role: RoleLabel }) {
  return (
    <span className="chip" translate="no">
      {role}
    </span>
  );
}

export function StatusLine({ status }: { status: AgentStatus }) {
  const t = useT();
  const info = STATUS_INFO[status];
  return (
    <div className={`status-line status-${status}`} data-testid="status-line">
      <span className="status-glyph" aria-hidden="true">
        {info.icon}
      </span>{" "}
      <span className="status-text">{info.line}</span>
      <span className="sr-only"> {t("status.sr", { label: info.label })}</span>
    </div>
  );
}
