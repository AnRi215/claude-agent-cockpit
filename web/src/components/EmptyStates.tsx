import type { SourceState } from "../../../shared/protocol";
import { useT, type TextKey } from "../i18n";

export function NoSessions() {
  const t = useT();
  return (
    <div className="empty-wrap">
      <div className="empty-panel" data-testid="empty-state">
        <h2>{t("empty.noSession")}</h2>
        <ol>
          <li>
            {t("empty.step1")} <code>node hooks/install-hooks.mjs</code> {t("empty.step1b")}
          </li>
          <li>{t("empty.step2")}</li>
          <li>{t("empty.step3")}</li>
        </ol>
      </div>
    </div>
  );
}

export function SessionMissing({ onAuto }: { onAuto: () => void }) {
  const t = useT();
  return (
    <div className="empty-wrap">
      <div className="empty-panel" data-testid="session-missing" role="status">
        <h2>{t("missing.title")}</h2>
        <p>{t("missing.text")}</p>
        <button type="button" className="empty-action" data-testid="session-auto" onClick={onAuto}>
          {t("missing.auto")}
        </button>
      </div>
    </div>
  );
}

const SOURCE_TEXT: Record<string, TextKey> = {
  missing: "source.missing",
  unreadable: "source.unreadable",
  empty: "source.empty"
};

export function SourceError({ source }: { source: SourceState }) {
  const t = useT();
  const text = t(SOURCE_TEXT[source.code ?? "missing"] ?? "source.other");
  return (
    <div className="empty-wrap">
      <div className="empty-panel error-panel" data-testid="source-error" role="alert">
        <h2>{t("source.title")}</h2>
        <p>{text}</p>
        <p className="empty-path">{source.path}</p>
      </div>
    </div>
  );
}
