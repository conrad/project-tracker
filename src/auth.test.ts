import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createAuth, type Auth } from "./auth.ts";
import { GitHubError } from "./errors.ts";
import { createStore, type Store } from "./store.ts";

type Call = { method: string; url: string; headers: Headers; body: Record<string, string> };

const HOUR = 3_600_000;
const SECRET = "client-secret-value";
let dir: string;
let store: Store;
let auth: Auth;
let now: number;
let calls: Call[];
let respond: (call: Call) => Response | Promise<Response>;

const grant = (name: string) => ({
  access_token: `ghu_${name}`,
  expires_in: 28_800,
  refresh_token: `ghr_${name}`,
  refresh_token_expires_in: 15_897_600,
  token_type: "bearer",
  scope: "",
});
const isTokenRequest = (call: Call) => call.url === "https://github.com/login/oauth/access_token";
const working = (call: Call) => {
  if (isTokenRequest(call))
    return Response.json(grant(call.body["grant_type"] === "refresh_token" ? "renewed" : "first"));
  if (call.url === "https://api.github.com/user") return Response.json({ id: 7, login: "ann" });
  return new Response(null, { status: 204 });
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tracker-auth-"));
  now = 1_700_000_000_000;
  calls = [];
  respond = working;
  store = createStore({ path: join(dir, "t.db"), key: randomBytes(32), now: () => now });
  auth = createAuth({
    fetch: async (input, init) => {
      const call = {
        method: init?.method ?? "GET",
        url: String(input),
        headers: new Headers(init?.headers),
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : {},
      };
      calls.push(call);
      return respond(call);
    },
    store,
    now: () => now,
    clientId: "client-id",
    clientSecret: SECRET,
    baseUrl: "https://tracker.example",
  });
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true });
});

const signIn = async () => store.session(await auth.finish("the-code", "the-verifier"))!;
const problemOf = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(GitHubError);
  const text = `${(error as Error).message} ${JSON.stringify(error)} ${(error as Error).stack}`;
  for (const secret of ["ghu_", "ghr_", "the-code", "the-verifier", SECRET])
    expect(text).not.toContain(secret);
  return (error as GitHubError).problem;
};

test("begin sends people to GitHub with a fresh state and a matching challenge", () => {
  const first = auth.begin();
  const url = new URL(first.url);
  expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: "client-id",
    redirect_uri: "https://tracker.example/auth/callback",
    state: first.state,
    code_challenge: createHash("sha256").update(first.verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  const second = auth.begin();
  expect(second.state).not.toBe(first.state);
  expect(second.verifier).not.toBe(first.verifier);
});

test("finish exchanges the code and starts a session for the GitHub account", async () => {
  expect(await signIn()).toMatchObject({
    userId: 7,
    login: "ann",
    tokens: {
      access: "ghu_first",
      accessExpires: now + 8 * HOUR,
      refresh: "ghr_first",
      refreshExpires: now + 15_897_600_000,
    },
  });
  expect(calls[0]?.body).toEqual({
    client_id: "client-id",
    client_secret: SECRET,
    code: "the-code",
    code_verifier: "the-verifier",
    redirect_uri: "https://tracker.example/auth/callback",
  });
  expect(calls[1]?.headers.get("authorization")).toBe("Bearer ghu_first");
});

test("a rejected code doesn't start a session", async () => {
  respond = () => Response.json({ error: "bad_verification_code", error_description: "the-code is wrong" });
  expect(await problemOf(auth.finish("the-code", "the-verifier"))).toBe("signed-out");
});

test("a token response without a refresh token is refused", async () => {
  respond = () => Response.json({ access_token: "ghu_x", token_type: "bearer" });
  expect(await problemOf(auth.finish("the-code", "the-verifier"))).toBe("failed");
});

test("uses the current token while it has time left", async () => {
  const session = await signIn();
  calls = [];
  now += 8 * HOUR - 6 * 60_000;
  expect(await auth.accessToken(session)).toBe("ghu_first");
  expect(calls).toEqual([]);
});

test("renews a token that is about to expire, once for requests at the same time", async () => {
  const session = await signIn();
  calls = [];
  now += 8 * HOUR - 4 * 60_000;
  expect(await Promise.all([auth.accessToken(session), auth.accessToken(session)])).toEqual([
    "ghu_renewed",
    "ghu_renewed",
  ]);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.body).toEqual({
    client_id: "client-id",
    client_secret: SECRET,
    grant_type: "refresh_token",
    refresh_token: "ghr_first",
  });
  expect(store.tokens(session.key)).toMatchObject({ access: "ghu_renewed", refresh: "ghr_renewed" });
});

test("a request that read the session before it was renewed uses the new token", async () => {
  const stale = await signIn();
  now += 8 * HOUR;
  await auth.accessToken(stale);
  calls = [];
  expect(await auth.accessToken(stale)).toBe("ghu_renewed");
  expect(calls).toEqual([]);
});

test("a refused renewal ends the session", async () => {
  const session = await signIn();
  now += 8 * HOUR;
  respond = () => Response.json({ error: "bad_refresh_token" });
  expect(await problemOf(auth.accessToken(session))).toBe("signed-out");
  expect(store.tokens(session.key)).toBeNull();
  expect(await problemOf(auth.accessToken(session))).toBe("signed-out");
});

test.each([
  ["the network fails", () => Promise.reject(new TypeError("fetch failed")), "offline"],
  ["GitHub has an error", () => new Response("oops", { status: 502 }), "failed"],
  [
    "the app's own credentials are wrong",
    () => Response.json({ error: "incorrect_client_credentials" }),
    "failed",
  ],
])("a renewal keeps the session when %s", async (_, response, problem) => {
  const session = await signIn();
  now += 8 * HOUR;
  respond = response;
  expect(await problemOf(auth.accessToken(session))).toBe(problem);
  expect(store.tokens(session.key)).not.toBeNull();
  respond = working;
  expect(await auth.accessToken(session)).toBe("ghu_renewed");
});

test("signing out ends the session and revokes its current token", async () => {
  const session = await signIn();
  store.saveTokens(session.key, { ...session.tokens, access: "ghu_newer" });
  calls = [];
  await auth.signOut(session);
  expect(store.tokens(session.key)).toBeNull();
  expect(calls).toMatchObject([
    {
      method: "DELETE",
      url: "https://api.github.com/applications/client-id/token",
      body: { access_token: "ghu_newer" },
    },
  ]);
  expect(calls[0]?.headers.get("authorization")).toBe(`Basic ${btoa(`client-id:${SECRET}`)}`);
});

test("signing out works when GitHub can't be reached", async () => {
  const session = await signIn();
  respond = () => Promise.reject(new TypeError("fetch failed"));
  await auth.signOut(session);
  expect(store.tokens(session.key)).toBeNull();
});

test("deleting an account revokes the app's access, then removes the person", async () => {
  const session = await signIn();
  store.mark(7, 11, "pinned");
  now += 9 * HOUR;
  calls = [];
  expect(await auth.deleteAccount(session)).toBe(true);
  expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
    "POST https://github.com/login/oauth/access_token",
    "DELETE https://api.github.com/applications/client-id/grant",
  ]);
  expect(calls[1]?.body).toEqual({ access_token: "ghu_renewed" });
  expect(store.tokens(session.key)).toBeNull();
  expect(store.settings(7)).toEqual({ pinned: [], hidden: [] });
});

test("deleting an account works when GitHub can't be reached", async () => {
  const session = await signIn();
  store.mark(7, 11, "pinned");
  now += 9 * HOUR;
  respond = () => Promise.reject(new TypeError("fetch failed"));
  expect(await auth.deleteAccount(session)).toBe(false);
  expect(store.tokens(session.key)).toBeNull();
  expect(store.settings(7).pinned).toEqual([]);
});

test("signing out while the token is being renewed revokes the new one too", async () => {
  const session = await signIn();
  now += 8 * HOUR;
  const renewing = auth.accessToken(session).catch((error: unknown) => error);
  await auth.signOut(session);
  expect(await renewing).toMatchObject({ problem: "signed-out" });
  const revoked = calls.filter((call) => call.method === "DELETE").map((call) => call.body["access_token"]);
  expect(revoked).toContain("ghu_renewed");
});
