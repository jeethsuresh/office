import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  MoreHorizontal,
  Users,
  WifiOff,
  X,
} from "lucide-react";
import { DocumentSession, type User } from "@office/collaboration";
import {
  isOwned,
  WorkspaceAPI,
  WorkspaceRequestError,
  type Workspace,
  type DocumentMeta,
} from "./shared/api";
import { useMedia, useSession } from "./shared/hooks";
import { Modal } from "./shared/Modal";
import {
  WorkspaceToolsProvider,
  WorkspaceToolsSlot,
} from "./shared/WorkspaceTools";
import { DocumentView } from "./shell/DocumentView";
import { WorkspaceDialog, type WorkspaceAction } from "./shell/WorkspaceDialog";
import { ShareDialog } from "./shell/ShareDialog";
import type { ItemAction } from "./shell/Sidebar";
import { WorkspaceBrowser } from "./shell/WorkspaceBrowser";
import { Presence } from "./shell/Presence";
import { AccountAvatar, AccountMenu, type AccountProfile } from "./shell/AccountAvatar";
import { OfficeDataProvider } from "./shared/OfficeData";
const empty: Workspace = { id: "", folders: [], documents: [] };
type Route =
  | { view: "workspace"; folder: string; shared: boolean }
  | { view: "document"; id: string };
function readRoute(): Route {
  const params = new URLSearchParams(location.hash.slice(1));
  const id = params.get("document");
  return id && params.get("view") !== "workspace"
    ? { view: "document", id }
    : {
        view: "workspace",
        folder: params.get("folder") ?? "",
        shared: params.get("section") === "shared",
      };
}
function currentUser(): User {
  try {
    const stored = JSON.parse(localStorage.getItem("office:user") ?? "null");
    if (stored?.name && stored?.color) return stored;
  } catch {}
  const color = ["#4f83cf", "#cf6658", "#6d947d", "#9a78b1", "#a08027"][
    Math.floor(Math.random() * 5)
  ];
  const user = {
    name: `Guest ${Math.floor(Math.random() * 900) + 100}`,
    color,
  };
  try {
    localStorage.setItem("office:user", JSON.stringify(user));
  } catch {}
  return user;
}
function SessionHeader({
  session,
  onShare,
}: {
  session: DocumentSession;
  onShare?: () => void;
}) {
  const { status } = useSession(session);
  return (
    <>
      <span
        className={`sync-state ${status}`}
        title={session.error || "Content syncs automatically"}
      >
        <i />
        {status === "synced"
          ? session.readOnly
            ? "Connected"
            : "All changes saved"
          : status === "saving"
            ? "Saving…"
            : status === "connecting"
              ? "Connecting…"
              : status === "offline"
                ? session.persistence
                  ? "Saved on this device"
                  : "Offline"
                : "Sync needs attention"}
      </span>
      <Presence session={session} />
      {onShare && (
        <button aria-label="Share" className="share-button" onClick={onShare}>
          <Users size={15} />
          <span>Share</span>
          <ArrowUpRight size={14} />
        </button>
      )}
    </>
  );
}
function ConnectedDocument({
  id,
  workspaceID,
  readOnly,
  api,
  user,
  onSession,
  documents,
}: {
  id: string;
  workspaceID: string;
  readOnly: boolean;
  api: WorkspaceAPI;
  user: User;
  onSession: (session: DocumentSession | null) => void;
  documents: DocumentMeta[];
}) {
  const [session] = useState(
    () =>
      new DocumentSession(
        id,
        api.baseURL,
        user,
        workspaceID || api.baseURL,
        false,
        readOnly,
        api.link,
      ),
  );
  useEffect(() => {
    onSession(session);
    return () => {
      onSession(null);
      session.destroy();
    };
  }, [session]);
  useEffect(() => session.setUser(user), [user, session]);
  return (
    <OfficeDataProvider
      session={session}
      documents={documents}
      api={api}
      user={user}
      namespace={workspaceID || api.baseURL}
    >
      <DocumentView session={session} />
    </OfficeDataProvider>
  );
}
export function App(props: {
  storageNamespace?: string;
  account?: AccountProfile;
  publicLink?: string;
  accountMenu?: { label: string; content: ReactNode };
  sessionMessage?: string;
}) {
  return (
    <WorkspaceToolsProvider>
      <OfficeApp {...props} />
    </WorkspaceToolsProvider>
  );
}
function OfficeApp({
  storageNamespace = "local",
  publicLink = "",
  account,
  accountMenu,
  sessionMessage,
}: {
  storageNamespace?: string;
  publicLink?: string;
  account?: AccountProfile;
  accountMenu?: { label: string; content: ReactNode };
  sessionMessage?: string;
}) {
  const api = useMemo(
    () =>
      new WorkspaceAPI(
        location.origin,
        publicLink,
        account ? storageNamespace : "",
      ),
    [publicLink, storageNamespace, !!account],
  );
  const workspaceKey =
    storageNamespace === "local"
      ? `office:workspace:${api.baseURL}`
      : `office:private-workspace:${storageNamespace}:${api.baseURL}`;
  const mobile = useMedia("(max-width: 760px)");
  const [workspace, setWorkspace] = useState<Workspace>(() => {
    try {
      if (publicLink) return empty;
      return JSON.parse(localStorage.getItem(workspaceKey) ?? "null") ?? empty;
    } catch {
      return empty;
    }
  });
  const [route, setRoute] = useState(readRoute);
  const selected = route.view === "document" ? route.id : "";
  const [action, setAction] = useState<WorkspaceAction | null>(null);
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [user, setUser] = useState(() => {
    const base = currentUser();
    if (publicLink)
      return {
        ...base,
        name: "Guest " + Math.floor(Math.random() * 900 + 100),
      };
    if (account)
      return {
        ...base,
        name: account.name || account.user_id || "Participant",
      };
    return base;
  });
  const [share, setShare] = useState<ItemAction | null>(null);
  const requestID = useRef(0);
  const [unavailable, setUnavailable] = useState("");
  const [linkError, setLinkError] = useState("");
  const [copied, setCopied] = useState(false);
  const [session, setSession] = useState<DocumentSession | null>(null);
  const refresh = useCallback(async () => {
    const seq = ++requestID.current;
    try {
      const params = new URLSearchParams(location.hash.slice(1));
      const token = params.get("link");
      if (account && token) {
        try {
          const target = readRoute();
          await api.visit(
            token,
            target.view === "document" ? target.id : undefined,
          );
        } catch (e) {
          // Keep the fragment for a retry or renewed session on transient
          // failures. Only consume a definitively invalid link.
          if (!(
            e instanceof WorkspaceRequestError && [400, 403].includes(e.status)
          ))
            throw e;
          if (seq === requestID.current) setLinkError(e.message);
        }
        if (seq !== requestID.current) return null;
        params.delete("link");
        history.replaceState(null, "", "#" + params.toString());
      }
      const data = await api.list();
      if (seq !== requestID.current) return null;
      setUnavailable("");
      setWorkspace(data);
      try {
        if (!publicLink)
          localStorage.setItem(
            workspaceKey,
            JSON.stringify(
              account
                ? {
                    ...data,
                    documents: data.documents.filter(isOwned),
                    folders: data.folders.filter(isOwned),
                  }
                : data,
            ),
          );
      } catch {
        setStorageError(
          "Device storage is unavailable or full. This workspace list may not be available offline.",
        );
      }
      setError("");
      setLoaded(true);
      return data;
    } catch (e) {
      if (seq !== requestID.current) return null;
      if (publicLink) {
        setWorkspace(empty);
        setUnavailable((e as Error).message);
      } else setError((e as Error).message);
      setLoaded(true);
      return null;
    }
  }, [api, !!account, workspaceKey, publicLink]);
  useEffect(() => {
    void refresh();
    const interval = setInterval(() => void refresh(), 5000);
    const accessChanged = () => {
      setAction(null);
      setShare(null);
      void refresh();
    };
    window.addEventListener("office:access-changed", accessChanged);
    return () => {
      clearInterval(interval);
      window.removeEventListener("office:access-changed", accessChanged);
    };
  }, [refresh]);
  useEffect(() => {
    const hash = () => {
      setShare(null);
      setAction(null);
      setLinkError("");
      setRoute(readRoute());
      void refresh();
    };
    window.addEventListener("hashchange", hash);
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        const browserSearch =
          globalThis.document.querySelector<HTMLInputElement>(
            '[aria-label="Search this folder"]',
          );
        if (browserSearch) {
          browserSearch.focus();
          return;
        }
        browse("", !!publicLink);
        setTimeout(
          () =>
            globalThis.document
              .querySelector<HTMLInputElement>(
                '[aria-label="Search this folder"]',
              )
              ?.focus(),
          50,
        );
      }
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("hashchange", hash);
      window.removeEventListener("keydown", key);
    };
  }, [refresh]);
  const linkSuffix = publicLink ? "&link=" + publicLink : "";
  function select(id: string) {
    setRoute({ view: "document", id });
    location.hash = `document=${id}${linkSuffix}`;
  }
  function browse(folder = "", shared = !!publicLink) {
    setRoute({ view: "workspace", folder, shared });
    location.hash = `view=workspace${shared ? "&section=shared" : ""}${folder ? `&folder=${encodeURIComponent(folder)}` : ""}${linkSuffix}`;
  }
  const document = workspace.documents.find((d) => d.id === selected);
  const folder = document
    ? workspace.folders.find((f) => f.id === document.folderId)
    : null;
  const currentFolder =
    route.view === "workspace"
      ? workspace.folders.find((f) => f.id === route.folder)
      : folder;
  const shared = document
    ? !isOwned(document)
    : currentFolder
      ? !isOwned(currentFolder)
      : !!publicLink || (route.view === "workspace" && route.shared);
  function saveUser(name: string) {
    const next = { ...user, name };
    setUser(next);
    try {
      localStorage.setItem("office:user", JSON.stringify(next));
    } catch {}
  }
  return (
    <div
      className={`office-app ${mobile ? "mobile-profile" : "desktop-profile"}`}
    >
      <main className="main-area">
        <header className="topbar">
          <button
            className="header-brand"
            aria-label="Open workspace"
            onClick={() => browse()}
          >
            <span className="brand-mark" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span>
              office<span className="brand-dot">.</span>
            </span>
          </button>
          {route.view === "document" && (
            <div className="breadcrumb">
              <button
                className="workspace-home-link"
                onClick={() => browse(folder?.id ?? "", shared)}
              >
                {folder?.name ?? (shared ? "Shared with Me" : "Home")}
              </button>
              <ChevronRight size={13} />
              <button
                className="document-name"
                disabled={
                  !document || document.role === "viewer" || !!publicLink
                }
                onClick={() =>
                  document && setAction({ kind: "document", item: document })
                }
              >
                {document?.name ?? "Document"}
              </button>
            </div>
          )}
          <WorkspaceToolsSlot />
          <div className="topbar-right">
            {document && session && (
              <>
                {session.readOnly && (
                  <span className="viewer-label">View only</span>
                )}
                <SessionHeader
                  session={session}
                  onShare={
                    publicLink
                      ? undefined
                      : () => setShare({ kind: "document", item: document })
                  }
                />
              </>
            )}
            {accountMenu ? (
              <AccountMenu account={account} label={accountMenu.label}>
                {accountMenu.content}
              </AccountMenu>
            ) : account && <AccountAvatar account={account} />}
            {document && document.role !== "viewer" && !publicLink && (
              <button
                className="icon-button"
                aria-label="Document options"
                disabled={!document}
                onClick={() =>
                  document && setAction({ kind: "document", item: document })
                }
              >
                <MoreHorizontal size={20} />
              </button>
            )}
          </div>
        </header>
        {sessionMessage && (
          <div className="connection-banner" role="status">{sessionMessage}</div>
        )}
        {linkError && (
          <div className="connection-banner" role="alert">
            {linkError}
          </div>
        )}
        {storageError && (
          <div className="connection-banner" role="status">
            {storageError}
          </div>
        )}
        {error && (
          <div className="connection-banner" role="status">
            <WifiOff size={15} />
            {workspace.documents.length
              ? "Server unavailable. Reconnect to check access and sync changes."
              : error}
            <button onClick={() => void refresh()}>Retry</button>
          </div>
        )}
        {unavailable ||
        (route.view === "workspace" && route.folder && !currentFolder) ? (
          <div className="workspace-empty">
            <h1>
              {!loaded ? "Loading…" : unavailable || "Folder unavailable"}
            </h1>
            {loaded && !publicLink && (
              <button className="primary-button" onClick={() => browse()}>
                Go Home
              </button>
            )}
          </div>
        ) : route.view === "workspace" ? (
          <WorkspaceBrowser
            workspace={workspace}
            folderID={route.folder}
            shared={shared}
            guest={!!publicLink}
            onShare={account ? setShare : undefined}
            onFolder={browse}
            onDocument={select}
            onAction={setAction}
          />
        ) : document ? (
          <ConnectedDocument
            key={`${workspace.id}:${document.id}:${document.role}`}
            readOnly={document.role === "viewer"}
            id={document.id}
            workspaceID={workspace.id}
            api={api}
            user={user}
            onSession={setSession}
            documents={workspace.documents}
          />
        ) : (
          <div className="workspace-empty">
            <h1>{loaded ? "Document unavailable" : "Loading workspace…"}</h1>
            {loaded && !publicLink && (
              <button className="primary-button" onClick={() => browse()}>
                Go Home
              </button>
            )}
          </div>
        )}
      </main>
      {action && (
        <WorkspaceDialog
          action={action}
          workspace={workspace}
          api={api}
          onClose={() => setAction(null)}
          onDone={(id) => {
            setAction(null);
            void refresh().then(() => {
              if (id) select(id);
            });
          }}
        />
      )}
      {share && account && (
        <ShareDialog
          target={share}
          api={api}
          onClose={() => setShare(null)}
          onChange={() => void refresh()}
        />
      )}
      {share && !account && (
        <Modal title="Share document" onClose={() => setShare(null)}>
          <p className="muted">
            Open this document in another browser on this server to edit
            together.
          </p>
          <label className="field-label">
            Your name
            <input
              className="field"
              value={user.name}
              maxLength={40}
              onChange={(e) => saveUser(e.target.value)}
            />
          </label>
          <div className="share-link">
            <code>{`${location.origin}/#document=${selected}`}</code>
            <button
              className="icon-button"
              aria-label="Copy document link"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(
                    `${location.origin}/#document=${selected}`,
                  );
                  setCopied(true);
                } catch {
                  setError(
                    "Copy is unavailable. Select the link and copy it manually.",
                  );
                }
              }}
            >
              {copied ? <Check size={17} /> : <Copy size={17} />}
            </button>
          </div>
          <p className="modal-footnote">
            For another device, run Office’s web server on your network and open
            its address on both devices.
          </p>
          <div className="modal-actions">
            <button className="primary-button" onClick={() => setShare(null)}>
              Keep creating
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
