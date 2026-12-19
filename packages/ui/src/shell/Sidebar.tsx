import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight, House, Users } from "lucide-react";
import {
  isOwned,
  type Folder as FolderMeta,
  type Workspace,
  type DocumentMeta,
} from "../shared/api";
import { ItemIcon } from "../shared/ItemIcon";
export type ItemAction =
  | { kind: "document"; item: DocumentMeta }
  | { kind: "folder"; item: FolderMeta };

export function Sidebar({
  workspace,
  shared,
  folderID,
  onFolder,
  onDocument,
}: {
  workspace: Workspace;
  shared: boolean;
  folderID: string;
  onFolder: (id: string, shared: boolean) => void;
  onDocument: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(new Set<string>());
  useEffect(() => {
    const ancestors = new Set<string>();
    let current = folderID;
    while (current && !ancestors.has(current)) {
      ancestors.add(current);
      current = workspace.folders.find((f) => f.id === current)?.parentId ?? "";
    }
    if (ancestors.size) setExpanded((prev) => new Set([...prev, ...ancestors]));
  }, [folderID, workspace.id]);
  function tree(parent: string, received: boolean, depth = 0): ReactNode {
    const folders = workspace.folders.filter(
      (f) => f.parentId === parent && isOwned(f) !== received,
    );
    const docs = workspace.documents.filter(
      (d) => d.folderId === parent && isOwned(d) !== received,
    );
    return (
      <>
        {folders.map((f) => {
          const open = expanded.has(f.id);
          const children =
            workspace.folders.some((child) => child.parentId === f.id) ||
            workspace.documents.some((child) => child.folderId === f.id);
          return (
            <div key={f.id}>
              <div
                className="nav-tree-row"
                style={{ paddingLeft: Math.min(depth, 6) * 13 }}
              >
                {children ? (
                  <button
                    className="nav-disclosure"
                    aria-label={`${open ? "Collapse" : "Expand"} ${f.name}`}
                    aria-expanded={open}
                    onClick={() => {
                      const next = new Set(expanded);
                      open ? next.delete(f.id) : next.add(f.id);
                      setExpanded(next);
                    }}
                  >
                    <ChevronRight size={14} />
                  </button>
                ) : (
                  <i className="nav-spacer" />
                )}
                <button
                  className="nav-item"
                  aria-current={folderID === f.id ? "page" : undefined}
                  title={f.name}
                  onClick={() => onFolder(f.id, received)}
                >
                  <ItemIcon kind="folder" shared={f.shared} />
                  <span>{f.name}</span>
                </button>
              </div>
              {open && tree(f.id, received, depth + 1)}
            </div>
          );
        })}
        {docs.map((d) => (
          <div
            className="nav-tree-row"
            key={d.id}
            style={{ paddingLeft: Math.min(depth, 6) * 13 + 22 }}
          >
            <button
              className="nav-item"
              onClick={() => onDocument(d.id)}
              title={d.name}
            >
              <ItemIcon kind="document" shared={d.shared} />
              <span>{d.name}</span>
            </button>
          </div>
        ))}
      </>
    );
  }
  return (
    <nav className="home-sidebar" aria-label="Workspace navigation">
      {[false, true].map((received) => (
        <div className="home-section" key={String(received)}>
          <button
            className="home-tab"
            aria-current={shared === received && !folderID ? "page" : undefined}
            onClick={() => onFolder("", received)}
          >
            {received ? <Users size={18} /> : <House size={18} />}
            {received ? "Shared with Me" : "Home"}
          </button>
          <div className="home-tree">{tree("", received)}</div>
        </div>
      ))}
    </nav>
  );
}
