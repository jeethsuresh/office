type AppLocation = { pathname: string; search: string; hash: string };

export function appReturnPath(current: AppLocation): string {
  const requested = new URLSearchParams(current.search).get("next");
  if (requested) return requested + (requested.includes("#") ? "" : current.hash);
  return current.pathname === "/login" ? "/" + current.hash : current.pathname + current.search + current.hash;
}

type SignInOptions = {
  enabled: boolean;
  hasSession: boolean;
  attempted: boolean;
  location: AppLocation;
};

export function shouldSignIn(options: SignInOptions) {
  return options.enabled && !options.hasSession && !options.attempted &&
    new URLSearchParams(options.location.search).get("auto") !== "off";
}

export function automaticSignInURL(options: SignInOptions, storage?: Storage): string | null {
  if (!shouldSignIn(options)) return null;
  const { hash } = options.location;
  const link = new URLSearchParams(hash.slice(1)).get("link");
  let next: string;
  if (link !== null) {
    if (!storage || !/^[a-f0-9]{48}$/.test(link)) return null;
    next = linkReturnPath(hash, storage);
  } else {
    next = appReturnPath(options.location);
  }
  return "/auth/gravitas/start?" + new URLSearchParams({ next, prompt: "none" });
}

// Keep the bearer token out of sign-in URLs and HTTP logs. Only a random
// return key crosses the redirect. It resolves in the originating tab.
export function linkReturnPath(hash: string, storage: Storage) {
  const params = new URLSearchParams(hash.slice(1));
  const token = params.get("link");
  if (!token || !/^[a-f0-9]{48}$/.test(token)) return "/";
  const key = crypto.randomUUID();
  storage.setItem("office:link:" + key, token);
  params.delete("link");
  params.set("resume", key);
  return "/#" + params;
}

export function restoreLink(hash: string, storage: Storage) {
  const params = new URLSearchParams(hash.slice(1));
  const key = params.get("resume");
  if (!key) return hash;
  const token = storage.getItem("office:link:" + key);
  storage.removeItem("office:link:" + key);
  params.delete("resume");
  if (token) params.set("link", token);
  return "#" + params;
}
