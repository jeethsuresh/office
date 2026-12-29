import { disconnectPush } from "./push";
import { DeviceFeatures } from "./pwa";
import { readOfflineSession, rememberSession, forgetSession, networkFailure } from "./offlineSession";
import React, { useEffect, useRef, useState } from "react";
import { App } from "@office/ui";
import { appReturnPath, automaticSignInURL, linkReturnPath, restoreLink, shouldSignIn } from "./automaticSignIn";
import { createSessionMonitor } from "./sessionMonitor";
import "./auth.css";

type User = { issuer: string; sub: string; user_id?: string; name?: string; picture?: string };
export function FederatedApp() {
  const readLink = () => new URLSearchParams(location.hash.slice(1)).get("link") ?? "";
  const [link, setLink] = useState(readLink);
  useEffect(() => {
    const change = () => setLink(readLink());
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  const [user, setUser] = useState<User | null>(null);
  const [local, setLocal] = useState(false);
  const [checking, setChecking] = useState(true);
  const [defaultDomain, setDefaultDomain] = useState("");
  const [error, setError] = useState("");
  const [autoSignIn, setAutoSignIn] = useState(false);
  const automaticAttempted = useRef(false);
  const userRef = useRef<User | null>(null);
  const federatedRef = useRef(false);
  const monitorRef = useRef<ReturnType<typeof createSessionMonitor<User>> | null>(null);
  useEffect(() => {
    let cancelled = false, initialized = false;
    void fetch("/auth/gravitas/config", { cache: "no-store", signal: AbortSignal.timeout(10_000) }).then(async response => {
      if (!response.ok) throw new Error("Unable to check sign-in");
      const config = await response.json() as { enabled: boolean; autoSignIn?: boolean; defaultDomain: string };
      if (cancelled) return;
      if (!config.enabled) { sessionStorage.setItem("office-auth-mode", "local"); setLocal(true); return; }
      setDefaultDomain(config.defaultDomain);
      federatedRef.current = true;
      try { sessionStorage.removeItem("office-auth-mode"); } catch { /* Tab storage is optional for guests. */ }
      const session = await fetch("/auth/gravitas/session", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(10_000) });
      if (cancelled) return;
      if ((session.ok || session.status === 401) && location.hash.includes("resume=")) {
        if (!session.ok) automaticAttempted.current = true;
        const hash = restoreLink(location.hash, sessionStorage);
        history.replaceState(null, "", location.pathname + location.search + hash);
        setLink(readLink());
      }
      if (session.ok) { const value = (await session.json() as { user: User }).user; if (cancelled) return; userRef.current = value; setUser(value); rememberSession({user: value, defaultDomain: config.defaultDomain}); setAutoSignIn(config.autoSignIn === true); }
      else if (session.status === 401) { void disconnectPush(); forgetSession(); setAutoSignIn(config.autoSignIn === true); }
      else throw new Error("Sign-in is temporarily unavailable");
    }).catch((error) => {
      if (cancelled) return;
      if (["127.0.0.1", "localhost", "[::1]"].includes(location.hostname) && sessionStorage.getItem("office-auth-mode") === "local") setLocal(true);
      else {
        const saved = readOfflineSession<{user: User; defaultDomain: string}>();
        if (networkFailure(error) && saved) { federatedRef.current = true; userRef.current = saved.user; setUser(saved.user); setDefaultDomain(saved.defaultDomain); setError("Offline. Your opened documents remain editable on this device."); }
        else setError("Connect to the server to sign in with Gravitas.");
      }
    }).finally(() => { if (!cancelled) { initialized = true; setChecking(false); } });
    const monitor = createSessionMonitor<User>({
      sessionURL: "/auth/gravitas/session", configURL: "/auth/gravitas/config", logoutURL: "/auth/gravitas/logout", csrfHeader: "X-Gravitas-CSRF",
      isAuthenticated: () => userRef.current !== null,
      onSession: value => { userRef.current = value; setUser(value); const saved = readOfflineSession<{defaultDomain: string}>(); if (saved) rememberSession({user: value, defaultDomain: saved.defaultDomain}); },
      onRevoked: () => { setLink(readLink()); void disconnectPush(); forgetSession(); userRef.current = null; setUser(null); },
      onAutoHint: setAutoSignIn,
      onUnavailable: value => setError(value ? "Sign-in is temporarily unavailable. Your local edits are kept on this device." : ""),
    });
    monitorRef.current = monitor;
    const expired = () => { void monitor.unauthorized(); };
    const resume = () => { if (initialized && federatedRef.current) void monitor.check(); };
    const visibility = () => { if (document.visibilityState === "visible") resume(); };
    const interval = setInterval(resume, 15_000);
    window.addEventListener("office:unauthorized", expired);
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", visibility);
    return () => { cancelled = true; monitor.dispose(); clearInterval(interval); window.removeEventListener("office:unauthorized", expired); window.removeEventListener("focus", resume); window.removeEventListener("online", resume); window.removeEventListener("pageshow", resume); document.removeEventListener("visibilitychange", visibility); };
  }, []);
  const options = { enabled: autoSignIn && !local, hasSession: !!user, attempted: automaticAttempted.current, location };
  const automatic = shouldSignIn(options);
  useEffect(() => {
    if (checking || !automatic || automaticAttempted.current) return;
    automaticAttempted.current = true;
    // Stash the credential only when redirecting. A shared sign-in hint is
    // never proof of identity, and tab storage may be disabled.
    try {
      const url = automaticSignInURL(options, link ? sessionStorage : undefined);
      if (url) { window.location.replace(url); return; }
    } catch { /* Keep public access available without tab storage. */ }
    setAutoSignIn(false);
  }, [checking, automatic, link]);
  if (local) return <div className="office-signed-in"><div className="office-workspace"><App accountMenu={{ label: "Office", content: <DeviceFeatures /> }} /></div></div>;
  if (checking || automatic) return <main className="office-auth"><p>Connecting to Gravitas…</p></main>;
  if (!user) {
    const next = appReturnPath(location);
    const query = new URLSearchParams({ next }).toString();
    if (link && /^[a-f0-9]{48}$/.test(link) && federatedRef.current) {
      return <div className="office-signed-in">
        <div className="office-workspace">
          <App key={link} publicLink={link} sessionMessage={error}
            accountMenu={{ label: "Viewing as a guest", content:
              <button className="account-session-action" type="button" onClick={() => {
                try {
                  const next = linkReturnPath(location.hash, sessionStorage);
                  location.assign("/login?auto=off&" + new URLSearchParams({next}));
                } catch {setError("Enable tab storage to save this link when signing in.")}
              }}>Sign in to save to Shared with Me</button>
            }} />
        </div>
      </div>;
    }
    return <main className="office-auth"><section className="office-auth-card">
      <span className="office-auth-kicker">GRAVITAS · OFFICE</span><h1>A place to work together.</h1>
      <p>Sign in with your Gravitas account to open your workspace.</p>
      {error && <p role="alert">{error}</p>}
      <form className="gravitas-login" action="/auth/gravitas/start" method="get">
        <input type="hidden" name="next" value={next} />
        <label htmlFor="gravitas-username">Username</label>
        <div className="gravitas-login-row"><input id="gravitas-username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder={`username@${defaultDomain}`} maxLength={256} required />
        <button type="submit" aria-label="Sign in" title="Sign in">🔥</button></div>
        <small>Without a domain, sign in at {defaultDomain}.</small>
      </form>
      <a href={"/auth/gravitas/register?" + query}>Register at {defaultDomain}</a>
    </section></main>;
  }
  const logout = async () => {
    await disconnectPush();
    try {
      const response = await fetch("/auth/gravitas/logout", { method: "POST", headers: { "X-Gravitas-CSRF": "1" }, credentials: "same-origin" });
      if (!response.ok) throw new Error("Unable to sign out");
      history.replaceState(null, "", "/login?auto=off");
      monitorRef.current?.localSignedOut();
      userRef.current = null; setUser(null);
    } catch { setError("Sign-out failed. Please try again."); }
  };
  return <div className="office-signed-in"><div className="office-workspace"><App
    key={`${user.issuer}|${user.sub}`}
    storageNamespace={`${user.issuer}|${user.sub}`}
    account={user}
    sessionMessage={error}
    accountMenu={{ label: user.name?.trim() || user.user_id || "Signed in", content: <>
      <DeviceFeatures />
      <button className="account-session-action" type="button" onClick={() => void logout()}>Sign out of Office</button>
    </> }}
  /></div></div>;
}
