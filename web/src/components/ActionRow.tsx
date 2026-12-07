import { splitAction } from "../format";
import { useT } from "../i18n";

export function ActionRow({ action }: { action?: string }) {
  const t = useT();
  if (!action) return <div className="tile-action tile-action-idle">{t("tile.noAction")}</div>;
  const { name, rest } = splitAction(action);
  return (
    <div className={`tile-action${name === "Bash" ? " tool-bash" : ""}`} title={action}>
      <span className="action-mark" aria-hidden="true">
        ⏺{" "}
      </span>
      {name ? (
        <strong className="ln-name" translate="no">
          {name}
        </strong>
      ) : null}
      {rest ? `${name ? " " : ""}${rest}` : ""}
    </div>
  );
}
