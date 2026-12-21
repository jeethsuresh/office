import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  Globe2,
  LockKeyhole,
  UserPlus,
  Users,
} from "lucide-react";
import { Modal } from "../shared/Modal";
import {
  isOwned,
  type Rule,
  type Sharing,
  type WorkspaceAPI,
} from "../shared/api";
import type { ItemAction } from "./Sidebar";

const labels = {
  editor: "Editor",
  viewer: "Viewer",
  none: "No access",
  "": "Restricted",
};

export function ShareDialog({
  target,
  api,
  onClose,
  onChange,
}: {
  target: ItemAction;
  api: WorkspaceAPI;
  onClose: () => void;
  onChange: () => void;
}) {
  const { item, kind } = target;
  const owner = isOwned(item);
  const [settings, setSettings] = useState<Sharing>();
  const [person, setPerson] = useState("");
  const [role, setRole] = useState<Rule>("viewer");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (owner)
      void api
        .sharing(item.id)
        .then(setSettings)
        .catch((e) => setError(e.message));
  }, [api, item.id, owner]);
  async function change(role: Rule, name?: string) {
    setBusy(true);
    setError("");
    setCopied(false);
    try {
      setSettings(await api.change(item.id, role, name));
      if (name === person) setPerson("");
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const people = settings
    ? [
        ...new Set([
          ...Object.keys(settings.people),
          ...Object.keys(settings.inherited),
        ]),
      ].sort()
    : [];
  const publicRole = settings?.public || settings?.inheritedPublic || "none";
  const hash =
    kind === "document"
      ? "document=" + item.id
      : "view=workspace&folder=" + item.id;
  const link =
    location.origin +
    "/#" +
    hash +
    (settings?.token ? "&link=" + settings.token : "");
  return (
    <Modal title={`Share ${kind}`} className="sharing-dialog" onClose={onClose}>
      <p className="share-item-name">{item.name}</p>
      {owner && settings && (
        <>
          <form
            className="invite-person"
            onSubmit={(e) => {
              e.preventDefault();
              if (person.trim()) void change(role, person.trim());
            }}
          >
            <label className="field-label">
              Invite by Gravitas username
              <input
                className="field"
                placeholder="username or username@domain"
                autoCapitalize="none"
                autoComplete="off"
                maxLength={256}
                required
                value={person}
                onChange={(e) => setPerson(e.target.value)}
              />
            </label>
            <select
              aria-label="Invitation access"
              value={role}
              onChange={(e) => setRole(e.target.value as Rule)}
            >
              <option value="viewer">Viewer</option>
              <option value="editor">Editor</option>
            </select>
            <button
              className="primary-button"
              disabled={busy || !person.trim()}
            >
              <UserPlus size={15} /> Invite
            </button>
          </form>
          <h3>
            <Users size={16} /> People with access
          </h3>
          <div className="permission-row">
            <strong>You</strong>
            <span>Owner</span>
          </div>
          {people.map((name) => {
            const inherited = settings.inherited[name];
            const own = settings.people[name];
            return (
              <div key={name} className="permission-row">
                <div>
                  {name}
                  {inherited && (
                    <small>
                      {own ? "Overrides folder" : "Inherited from folder"}
                    </small>
                  )}
                </div>
                <select
                  aria-label={"Access for " + name}
                  disabled={busy}
                  value={own ?? ""}
                  onChange={(e) => void change(e.target.value as Rule, name)}
                >
                  <option value="">
                    {inherited ? "Inherit · " + labels[inherited] : "Remove"}
                  </option>
                  <option value="viewer">Viewer</option>
                  <option value="editor">Editor</option>
                  {(inherited || settings.token || own === "none") && (
                    <option value="none">No access</option>
                  )}
                </select>
              </div>
            );
          })}
          <h3>
            {publicRole === "none" ? (
              <LockKeyhole size={16} />
            ) : (
              <Globe2 size={16} />
            )}{" "}
            Link access
          </h3>
          <div className="permission-row">
            <div>
              {publicRole === "none"
                ? "Only invited people"
                : "Anyone with the link"}
              {settings.hasParent && !settings.public && (
                <small>Inherited from folder</small>
              )}
            </div>
            <select
              aria-label="Public link access"
              disabled={busy}
              value={settings.public || (settings.hasParent ? "" : "none")}
              onChange={(e) => void change(e.target.value as Rule)}
            >
              {settings.hasParent && (
                <option value="">
                  Inherit ·{" "}
                  {settings.inheritedPublic === "none"
                    ? "Restricted"
                    : labels[settings.inheritedPublic]}
                </option>
              )}
              <option value="none">Restricted</option>
              <option value="viewer">Viewer</option>
              <option value="editor">Editor</option>
            </select>
          </div>
          {kind === "folder" && (
            <p className="modal-footnote">
              Access applies to all files and subfolders, including new ones,
              unless you override it there.
            </p>
          )}
          {settings.token && (
            <p className="modal-footnote">
              {!settings.public
                ? "This link also grants access to the shared parent folder. "
                : ""}
              Anyone with the link can{" "}
              {publicRole === "editor" ? "edit" : "view"} without signing in.
              Individual roles apply when signed in. Restrict the link to
              prevent anonymous access.
            </p>
          )}
          {settings.linkOpens?.length ? (
            <section aria-label="Signed-in link visitors">
              <h3>
                <Users size={16} /> Signed-in link visitors
              </h3>
              {settings.linkOpens.map(({ handle, openedAt }) => (
                <div className="permission-row" key={handle + openedAt}>
                  <div>{handle}</div>
                  <time dateTime={openedAt} title="Last opened">
                    {new Date(openedAt).toLocaleString(undefined, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </time>
                </div>
              ))}
            </section>
          ) : null}
        </>
      )}
      {!owner && (
        <p className="muted">
          You’re {item.role === "editor" ? "an editor" : "a viewer"}. Only the
          owner can change access. This link works for people who already have
          access.
        </p>
      )}
      {owner && !settings && !error && (
        <p role="status">Loading sharing settings…</p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {(settings || !owner) && (
        <div className="share-link">
          <input
            aria-label="Share link"
            readOnly
            value={link}
            onFocus={(e) => e.target.select()}
          />
          <button
            className="secondary-button"
            disabled={busy}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(link);
                setCopied(true);
              } catch {
                setError("Select the link and copy it manually.");
              }
            }}
          >
            {copied ? <Check size={16} /> : <Copy size={16} />}
            {copied ? "Copied" : "Copy link"}
          </button>
        </div>
      )}
      <div className="modal-actions">
        <button className="primary-button" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}
