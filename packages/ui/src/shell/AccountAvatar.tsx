import { useEffect, useId, useRef, useState, type ReactNode } from "react";

export type AccountProfile = {
  user_id?: string;
  name?: string | null;
  picture?: string | null;
};
export function accountInitials(name?: string | null) {
  const words = name?.trim().split(/\s+/u).filter(Boolean) ?? [];
  return words.length
    ? [words[0], ...(words.length > 1 ? [words[words.length - 1]] : [])]
        .map((word) => Array.from(word)[0])
        .join("")
        .toLocaleUpperCase()
    : "?";
}
export function AccountAvatar({ account }: { account: AccountProfile }) {
  const [failedPicture, setFailedPicture] = useState<string | null>(null);
  const label = account.name?.trim() || account.user_id?.trim() || "Signed in";
  return (
    <span
      className="account-avatar"
      role="img"
      aria-label={label}
      title={label}
    >
      {account.picture && failedPicture !== account.picture ? (
        <img
          src={account.picture}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setFailedPicture(account.picture!)}
        />
      ) : (
        accountInitials(account.name)
      )}
    </span>
  );
}

export function AccountMenu({
  account,
  label,
  children,
}: {
  account?: AccountProfile;
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelID = useId();

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    const navigate = () => setOpen(false);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("hashchange", navigate);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("hashchange", navigate);
    };
  }, [open]);

  return (
    <div className="account-menu" ref={root}>
      <button
        type="button"
        ref={trigger}
        className="account-menu-trigger"
        aria-label={`Account menu: ${label}`}
        aria-expanded={open}
        aria-controls={panelID}
        title={label}
        onClick={() => setOpen((value) => !value)}
      >
        <AccountAvatar account={account ?? { name: label }} />
      </button>
      <div className="account-menu-panel" id={panelID} hidden={!open}>
        <strong className="account-menu-name">{label}</strong>
        {children}
      </div>
    </div>
  );
}
