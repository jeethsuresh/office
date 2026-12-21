import { describe, expect, test } from "bun:test";
import { appReturnPath, automaticSignInURL, linkReturnPath, restoreLink } from "../../apps/web/src/automaticSignIn";

const current = { pathname: "/", search: "?view=workspace", hash: "#document=abc" };
const options = { enabled: true, hasSession: false, attempted: false, location: current };

describe("automatic Gravitas sign-in", () => {
  test("preserves the requested document while requesting passive authentication", () => {
    const url = new URL(automaticSignInURL(options)!, "https://app.example");
    expect(url.pathname).toBe("/auth/gravitas/start");
    expect(url.searchParams.get("prompt")).toBe("none");
    expect(url.searchParams.get("next")).toBe("/?view=workspace#document=abc");
  });
  test("does not restart after a failed passive attempt, logout or an existing session", () => {
    expect(automaticSignInURL({ ...options, enabled: false })).toBeNull();
    expect(automaticSignInURL({ ...options, hasSession: true })).toBeNull();
    expect(automaticSignInURL({ ...options, attempted: true })).toBeNull();
    expect(automaticSignInURL({ ...options, location: { ...current, pathname: "/login", search: "?auto=off&next=%2F" } })).toBeNull();
  });
  test("keeps a fragment inherited through a server login redirect", () => {
    expect(appReturnPath({ pathname: "/login", search: "?next=%2Farticles", hash: "#saved" })).toBe("/articles#saved");
    expect(appReturnPath({ pathname: "/login", search: "?next=%2F%23document%3Dxyz", hash: "#old" })).toBe("/#document=xyz");
  });
});

test("public links resume once without exposing the link credential in login requests", () => {
  const data = new Map<string,string>();
  const storage = {
    getItem: (key:string) => data.get(key),
    setItem: (key:string, value:string) => data.set(key,value),
    removeItem: (key:string) => data.delete(key),
  } as unknown as Storage;
  const token="a".repeat(48);
  const hash="#view=workspace&folder=studio&link="+token;
  const next=linkReturnPath(hash,storage);
  expect(next).not.toContain(token);
  expect(restoreLink(next.slice(1),storage)).toBe(hash);
  expect(restoreLink(next.slice(1),storage)).not.toContain(token);
});

test("passive sign-in for a public document sends only a single-use return key", () => {
  const token = "b".repeat(48);
  const hash = "#document=welcome&link=" + token;
  const request = { ...options, location: { ...current, hash } };
  const storage = new Map<string, string>();
  const tab = {
    setItem: (k: string, v: string) => storage.set(k, v),
    getItem: (k: string) => storage.get(k),
    removeItem: (k: string) => storage.delete(k),
  } as unknown as Storage;
  expect(automaticSignInURL(request)).toBeNull();
  expect(automaticSignInURL({ ...request, hasSession: true }, tab)).toBeNull();
  expect(storage.size).toBe(0);
  const url = new URL(automaticSignInURL(request, tab)!, "https://app.example");
  expect(url.searchParams.get("prompt")).toBe("none");
  expect(url.href).not.toContain(token);
  const next = url.searchParams.get("next")!;
  expect(next).toStartWith("/#document=welcome&resume=");
  expect(restoreLink(next.slice(1), tab)).toBe(hash);
  expect(storage.size).toBe(0);
});
