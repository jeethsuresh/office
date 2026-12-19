import { FileText, Folder, UsersRound } from "lucide-react";

export function ItemIcon({
  kind,
  shared,
  size = 17,
}: {
  kind: "document" | "folder";
  shared?: boolean;
  size?: number;
}) {
  const Icon = kind === "folder" ? Folder : FileText;
  return (
    <i className="item-icon" title={shared ? "Shared" : undefined}>
      <Icon size={size} className={`browser-item-icon ${kind}`} />
      {shared && (
        <UsersRound
          className="shared-badge"
          aria-label="Shared"
          role="img"
          size={size >= 32 ? 19 : 13}
        />
      )}
    </i>
  );
}
