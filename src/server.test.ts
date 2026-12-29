import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hono } from "hono";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createFakeGitHub } from "../test/fake-github.ts";
import { createAuth } from "./auth.ts";
import { createGitHub } from "./github.ts";
import { createApp } from "./server.ts";
import { createStore, type Store } from "./store.ts";
import { createTracker } from "./tracker.ts";

const INSTALL = "https://github.com/apps/tracker/installations/new";
let dir: string;
let store: Store;
let now: number;
let github: ReturnType<typeof createFakeGitHub>;
let base: string;
let app: Hono;

function start(baseUrl: string) {
  base = baseUrl;
  const auth = createAuth({
    fetch: github.fetch,
    store,
    now: () => now,
    clientId: "id",
    clientSecret: "secret",
    baseUrl,
  });
  const tracker = createTracker({
    auth,
    store,
    now: () => now,
    github: (token) => createGitHub({ fetch: github.fetch, token }),
  });
  app = createApp({ auth, store, tracker, baseUrl, installUrl: INSTALL, now: () => now });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tracker-server-"));
  now = Date.parse("2026-12-19T12:00:00Z");
  store = createStore({ path: join(dir, "t.db"), key: randomBytes(32), now: () => now });
  github = createFakeGitHub(
    [
      {
        id: 1,
        login: "ann",
        repos: [
          { name: "ann-app", daysAgo: 1 },
          { name: "ann-old", daysAgo: 400 },
        ],
      },
      { id: 2, login: "bob", repos: [{ name: "bob-site", daysAgo: 1, private: true }] },
    ],
    () => now,
  );
  start("http://localhost:4400");
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true });
});

/** A browser: keeps cookies, and sends Origin with a POST. */
function browser() {
  const cookies = new Map<string, string>();
  const send = async (method: string, path: string, headers: Record<string, string> = {}) => {
    const response = await app.request(base + path, {
      method,
      headers: {
        cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
        ...(method === "POST" ? { origin: base } : {}),
        ...headers,
      },
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const at = pair!.indexOf("=");
      if (/max-age=0/i.test(line)) cookies.delete(pair!.slice(0, at));
      else cookies.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
    return response;
  };
  return {
    cookies,
    get: (path: string, headers?: Record<string, string>) => send("GET", path, headers),
    post: (path: string, headers?: Record<string, string>) => send("POST", path, headers),
    text: async (path: string) => (await send("GET", path)).text(),
    async signIn(login: string) {
      const response = await send("POST", "/sign-in");
      const state = new URL(response.headers.get("location")!).searchParams.get("state");
      return send("GET", `/auth/callback?code=code-${login}&state=${state}`);
    },
  };
}

test("signed out, the home page only offers sign-in", async () => {
  const page = await browser().text("/");
  expect(page).toContain('action="/sign-in"');
  expect(github.requests).toEqual([]);
});

test("the plan instructions, privacy page and health check are public", async () => {
  expect((await browser().get("/plan-format")).status).toBe(200);
  expect((await browser().get("/privacy")).status).toBe(200);
  const health = await app.request("http://10.0.0.5/healthz");
  expect([health.status, await health.text()]).toEqual([200, "ok"]);
});

test("signing in shows the person's own dashboard", async () => {
  const ann = browser();
  const response = await ann.signIn("ann");
  expect([response.status, response.headers.get("location")]).toEqual([303, "/"]);
  expect([...ann.cookies.keys()]).toEqual(["session"]);
  const page = await ann.text("/");
  expect(page).toContain("ann-app");
  expect(page).toContain(INSTALL);
});

test("cookies are out of reach of scripts and other sites", async () => {
  const response = await browser().signIn("ann");
  const cookie = response.headers.getSetCookie().find((line) => line.startsWith("session="))!;
  expect(cookie).toMatch(/HttpOnly/i);
  expect(cookie).toMatch(/SameSite=Lax/i);
  expect(cookie).toMatch(/Path=\//i);
  expect(cookie).toMatch(/Max-Age=2592000/i);
  expect(cookie).not.toMatch(/Secure/i);
});

test("on https, cookies are secure and tied to the host", async () => {
  start("https://tracker.example");
  const ann = browser();
  const response = await ann.signIn("ann");
  expect([...ann.cookies.keys()]).toEqual(["__Host-session"]);
  expect(response.headers.getSetCookie().every((line) => /; Secure/i.test(line))).toBe(true);
  expect(await ann.text("/")).toContain("ann-app");
});

test.each([
  ["a different state", "/auth/callback?code=code-ann&state=wrong"],
  ["no state", "/auth/callback?code=code-ann"],
  ["cancelling on GitHub", "/auth/callback?error=access_denied"],
])("%s doesn't sign in", async (_, path) => {
  const ann = browser();
  await ann.post("/sign-in");
  const response = await ann.get(path);
  expect(response.status).toBe(400);
  expect(await response.text()).toContain('role="status"');
  expect(github.requests).toEqual([]);
  expect(ann.cookies.size).toBe(0);
});

test("a sign-in link can't be used twice, or in another browser", async () => {
  const ann = browser();
  const response = await ann.post("/sign-in");
  const state = new URL(response.headers.get("location")!).searchParams.get("state");
  const link = `/auth/callback?code=code-ann&state=${state}`;
  expect((await browser().get(link)).status).toBe(400);
  expect((await ann.get(link)).status).toBe(303);
  expect((await ann.get(link)).status).toBe(400);
});

test("a code GitHub refuses returns to sign-in with a message", async () => {
  const response = await browser().signIn("nobody!");
  expect(response.status).toBe(400);
  expect(await response.text()).toContain('role="status"');
});

test("two people signed in at once never see each other's data", async () => {
  const [ann, bob] = [browser(), browser()];
  await Promise.all([ann.signIn("ann"), bob.signIn("bob")]);
  await ann.post("/repos/101/pin");
  await bob.post("/repos/100/hide");
  const [annPage, bobPage] = await Promise.all([ann.text("/"), bob.text("/")]);
  expect(annPage).toContain('action="/repos/101/unpin"');
  expect(annPage).toContain('action="/repos/100/hide"');
  expect(annPage).not.toContain("bob");
  expect(bobPage).toContain("bob-site");
  expect(bobPage).not.toContain("ann-");
  expect(store.settings(2)).toEqual({ pinned: [], hidden: [] });
});

test("refresh reloads, and an ordinary visit doesn't", async () => {
  const ann = browser();
  await ann.signIn("ann");
  await ann.get("/");
  github.requests.length = 0;
  await ann.get("/");
  expect(github.requests).toEqual([]);
  expect((await ann.post("/refresh")).status).toBe(303);
  expect(github.requests).toContain("GET /user/installations");
});

test("coming back from choosing repos reloads them", async () => {
  const ann = browser();
  await ann.signIn("ann");
  await ann.get("/");
  github.requests.length = 0;
  const response = await ann.get("/setup?installation_id=1&setup_action=update");
  expect([response.status, response.headers.get("location")]).toEqual([303, "/"]);
  expect(github.requests).toContain("GET /user/installations");
  expect((await browser().get("/setup")).headers.get("location")).toBe("/");
});

test("signed out, changes do nothing", async () => {
  for (const path of ["/refresh", "/sign-out", "/delete-account", "/repos/100/pin"]) {
    const response = await browser().post(path);
    expect([response.status, response.headers.get("location")]).toEqual([303, "/"]);
  }
  expect(github.requests).toEqual([]);
});

test("an unknown action is not found", async () => {
  const ann = browser();
  await ann.signIn("ann");
  expect((await ann.post("/repos/100/explode")).status).toBe(404);
  expect((await ann.get("/nope")).status).toBe(404);
});

test("two tabs opened after the GitHub token expired both load, with one renewal", async () => {
  const ann = browser();
  await ann.signIn("ann");
  now += 9 * 3_600_000;
  github.requests.length = 0;
  const pages = await Promise.all([ann.text("/"), ann.text("/")]);
  for (const page of pages) expect(page).toContain("ann-app");
  expect(github.requests.filter((request) => request.includes("access_token"))).toHaveLength(1);
});

test("works behind a proxy that handles https", async () => {
  start("https://tracker.example");
  const response = await app.request("http://tracker.example/sign-in", {
    method: "POST",
    headers: { origin: "https://tracker.example" },
  });
  expect(response.status).toBe(303);
  expect(response.headers.getSetCookie()[0]).toMatch(/^__Host-sign-in=.*; Secure/);
});

test("repo addresses that aren't numbers are not found", async () => {
  const ann = browser();
  await ann.signIn("ann");
  expect((await ann.post("/repos/1e2/pin")).status).toBe(404);
});

test("signing out ends the session for a copied cookie too", async () => {
  const ann = browser();
  await ann.signIn("ann");
  const copied = ann.cookies.get("session")!;
  await ann.post("/sign-out");
  expect(ann.cookies.size).toBe(0);
  expect(github.requests).toContain("DELETE /applications/id/token");
  expect(
    await browser()
      .get("/", { cookie: `session=${copied}` })
      .then((r) => r.text()),
  ).toContain('action="/sign-in"');
});

test("deleting an account removes everything kept about the person", async () => {
  const ann = browser();
  await ann.signIn("ann");
  await ann.post("/repos/100/pin");
  const response = await ann.post("/delete-account");
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("https://github.com/settings/installations");
  expect(github.requests).toContain("DELETE /applications/id/grant");
  expect(store.settings(1).pinned).toEqual([]);
  expect(await ann.text("/")).toContain('action="/sign-in"');
});

test("when GitHub access was removed, the session ends with an explanation", async () => {
  const ann = browser();
  await ann.signIn("ann");
  github.revoked.add("ann");
  const page = await ann.text("/");
  expect(page).toContain('role="status"');
  expect(page).toContain('action="/sign-in"');
  expect(ann.cookies.size).toBe(0);
});

test("GitHub being down doesn't sign anyone out", async () => {
  const ann = browser();
  await ann.signIn("ann");
  github.down = true;
  expect(await ann.text("/")).toContain("reach GitHub.");
  github.down = false;
  expect(await ann.text("/")).toContain("ann-app");
});

test("other hosts and other sites are refused", async () => {
  expect((await app.request("http://evil.example/")).status).toBe(403);
  const ann = browser();
  await ann.signIn("ann");
  expect((await ann.post("/sign-out", { origin: "https://evil.example" })).status).toBe(403);
  expect((await app.request(`${base}/sign-in`, { method: "POST" })).status).toBe(403);
  expect(await ann.text("/")).toContain("ann-app");
});

test("every page is sent with protective headers", async () => {
  for (const path of ["/", "/privacy", "/nope"]) {
    const { headers } = await browser().get(path);
    expect(headers.get("cache-control")).toBe("no-store");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("referrer-policy")).toBe("same-origin");
    expect(headers.get("content-security-policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://github.com; base-uri 'none'; frame-ancestors 'none'",
    );
  }
});
