import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { GitHubError } from "./errors.ts";
import type { GitHub } from "./github.ts";
import type { RepoDetail, RepoSummary } from "./model.ts";
import { createStore, type Session, type Store } from "./store.ts";
import { createTracker, type Tracker } from "./tracker.ts";

const MINUTE = 60_000;
const START = Date.parse("2026-12-19T12:00:00Z");
const EMPTY: RepoDetail = {
  defaultBranch: "main",
  commits: [],
  plan: null,
  planProblem: null,
  planHistory: [],
  prs: [],
  prCount: 0,
  factoryRuns: [],
};

let dir: string;
let store: Store;
let tracker: Tracker;
let now: number;
let ann: Session;
let bob: Session;
let asked: string[];
let repos: Record<string, RepoSummary[]>;
let listRepos: (token: string) => Promise<{ repos: RepoSummary[]; installed: boolean }>;
let readRepo: (repo: RepoSummary) => Promise<RepoDetail>;
let accessToken: (session: Session) => Promise<string>;

const IDS = ["ann/app", "ann/old", "bob/site", "ann/broken", "ann/quiet"];
const idOf = (nameWithOwner: string) =>
  IDS.indexOf(nameWithOwner) + 1 || 100 + Number(/\d+$/.exec(nameWithOwner)?.[0]);
const repo = (nameWithOwner: string, daysAgo = 1): RepoSummary => ({
  id: idOf(nameWithOwner),
  nameWithOwner,
  name: nameWithOwner.split("/")[1]!,
  url: `https://github.com/${nameWithOwner}`,
  pushedAt: new Date(START - daysAgo * 86_400_000).toISOString(),
  isPrivate: false,
});
const signIn = (id: number, login: string) =>
  store.session(
    store.signIn({ id, login }, { access: login, accessExpires: 0, refresh: "", refreshExpires: 0 }),
  )!;
const names = (state: Awaited<ReturnType<Tracker["load"]>>) =>
  state.snapshot?.repos.map((r) => r.nameWithOwner);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tracker-load-"));
  now = START;
  store = createStore({ path: join(dir, "t.db"), key: randomBytes(32), now: () => now });
  ann = signIn(1, "ann");
  bob = signIn(2, "bob");
  asked = [];
  repos = { ann: [repo("ann/app"), repo("ann/old", 400)], bob: [repo("bob/site")] };
  listRepos = async (token) => ({ repos: repos[token]!, installed: true });
  readRepo = async () => EMPTY;
  accessToken = async (session) => session.login;
  const github = (token: string): GitHub => ({
    listRepos: (userId) => {
      asked.push(`list ${token} ${userId}`);
      return listRepos(token);
    },
    readRepo: (wanted) => {
      asked.push(`read ${token} ${wanted.nameWithOwner}`);
      return readRepo(wanted);
    },
  });
  tracker = createTracker({
    auth: { accessToken: (session) => accessToken(session) },
    store,
    github,
    now: () => now,
  });
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true });
});

test("loads repos, and details for the ones shown", async () => {
  repos["ann"]!.push(repo("ann/quiet", 60));
  const state = await tracker.load(ann);
  expect(state).toMatchObject({ problem: null, snapshot: { loadedAt: START, installed: true } });
  expect(names(state)).toEqual(["ann/app", "ann/old", "ann/quiet"]);
  expect([...state.snapshot!.details.keys()]).toEqual(["ann/app", "ann/quiet"]);
});

test("keeps data for five minutes unless asked to refresh", async () => {
  await tracker.load(ann);
  asked = [];
  now += 5 * MINUTE - 1;
  await tracker.load(ann);
  expect(asked).toEqual([]);
  await tracker.load(ann, { force: true });
  expect(asked).toHaveLength(2);
  asked = [];
  now += 5 * MINUTE;
  await tracker.load(ann);
  expect(asked).toHaveLength(2);
});

test("two requests at the same time share one load", async () => {
  await Promise.all([tracker.load(ann), tracker.load(ann), tracker.load(ann, { force: true })]);
  expect(asked).toHaveLength(2);
});

test("people only ever get their own repos and marks", async () => {
  const [annState, bobState] = await Promise.all([tracker.load(ann), tracker.load(bob)]);
  expect(names(annState)).toEqual(["ann/app", "ann/old"]);
  expect(names(bobState)).toEqual(["bob/site"]);
  expect(asked).toContain("list bob 2");
  await tracker.change(ann, "pin", idOf("ann/app"));
  await tracker.change(bob, "pin", idOf("ann/app"));
  expect((await tracker.load(ann)).settings.pinned).toEqual([idOf("ann/app")]);
  expect((await tracker.load(bob)).settings.pinned).toEqual([]);
});

test("reads at most six repos at a time", async () => {
  repos["ann"] = Array.from({ length: 20 }, (_, index) => repo(`ann/r${index}`));
  let running = 0;
  let most = 0;
  readRepo = async () => {
    most = Math.max(most, ++running);
    await new Promise((resolve) => setImmediate(resolve));
    running--;
    return EMPTY;
  };
  expect((await tracker.load(ann)).snapshot?.details.size).toBe(20);
  expect(most).toBe(6);
});

test("one repo that fails doesn't stop the others", async () => {
  repos["ann"]!.push(repo("ann/broken"));
  readRepo = async (wanted) => {
    if (wanted.name === "broken") throw new GitHubError("failed", "GitHub answered 502 for /graphql");
    return EMPTY;
  };
  const { snapshot, problem } = await tracker.load(ann);
  expect(problem).toBeNull();
  expect(snapshot?.details.get("ann/broken")).toEqual({ error: "GitHub answered 502 for /graphql" });
  expect(snapshot?.details.get("ann/app")).toEqual({ detail: EMPTY });
});

test("running out of requests on one repo stops the whole load", async () => {
  readRepo = () => Promise.reject(new GitHubError("rate-limited", "x"));
  expect(await tracker.load(ann)).toMatchObject({ snapshot: null, problem: "rate-limited" });
});

test("one repo that times out doesn't stop the others", async () => {
  repos["ann"]!.push(repo("ann/broken"));
  readRepo = async (wanted) => {
    if (wanted.name === "broken") throw new GitHubError("offline", "No answer from GitHub for /graphql");
    return EMPTY;
  };
  const { snapshot, problem } = await tracker.load(ann);
  expect(problem).toBeNull();
  expect(snapshot?.details.get("ann/broken")).toEqual({ error: "No answer from GitHub for /graphql" });
});

test("when no repo can be reached, GitHub is offline, without trying every repo", async () => {
  repos["ann"] = Array.from({ length: 30 }, (_, index) => repo(`ann/r${index}`));
  readRepo = () => Promise.reject(new GitHubError("offline", "x"));
  expect(await tracker.load(ann)).toMatchObject({ snapshot: null, problem: "offline" });
  expect(asked.length).toBeLessThan(15);
});

test("data going stale while a token is renewed doesn't break a load", async () => {
  await tracker.load(ann);
  await tracker.change(ann, "pin", idOf("ann/old"));
  const waiting: (() => void)[] = [];
  accessToken = (session) => new Promise((resolve) => waiting.push(() => resolve(session.login)));
  const first = tracker.load(ann);
  now += 6 * MINUTE;
  const second = tracker.load(signIn(1, "ann"));
  expect(waiting).toHaveLength(2);
  waiting.forEach((release) => release());
  expect((await first).problem).toBeNull();
  expect((await second).problem).toBeNull();
});

test("a failed refresh keeps the data already in memory", async () => {
  await tracker.load(ann);
  now += MINUTE;
  listRepos = () => Promise.reject(new GitHubError("offline", "x"));
  expect(await tracker.load(ann, { force: true })).toMatchObject({
    problem: "offline",
    snapshot: { loadedAt: START },
  });
  now += 5 * MINUTE;
  expect(await tracker.load(ann)).toMatchObject({ problem: "offline", snapshot: null });
});

test("losing GitHub access returns no data", async () => {
  await tracker.load(ann);
  accessToken = () => Promise.reject(new GitHubError("signed-out", "x"));
  expect(await tracker.load(ann, { force: true })).toMatchObject({ problem: "signed-out", snapshot: null });
});

test("one browser losing access doesn't affect another signed in as the same person", async () => {
  const other = signIn(1, "ann");
  accessToken = async (session) => {
    if (session.key === other.key) throw new GitHubError("signed-out", "x");
    return session.login;
  };
  const [bad, good] = await Promise.all([tracker.load(other), tracker.load(ann)]);
  expect(bad.problem).toBe("signed-out");
  expect(good).toMatchObject({ problem: null, snapshot: { loadedAt: START } });
});

test("pinning an older repo reads just that repo", async () => {
  await tracker.load(ann);
  asked = [];
  await tracker.change(ann, "pin", idOf("ann/old"));
  const { snapshot } = await tracker.load(ann);
  expect(asked).toEqual(["read ann ann/old"]);
  expect(snapshot?.details.has("ann/old")).toBe(true);
});

test("pinning while a load is running still gets that repo's details", async () => {
  const loading = tracker.load(ann);
  store.mark(1, idOf("ann/old"), "pinned");
  await loading;
  expect((await tracker.load(ann)).snapshot?.details.has("ann/old")).toBe(true);
});

test("changes work on a page left open past five minutes", async () => {
  await tracker.load(ann);
  now += 60 * MINUTE;
  await tracker.change(ann, "hide", idOf("ann/app"));
  expect(store.settings(1).hidden).toEqual([idOf("ann/app")]);
});

test("pin, unpin, hide and unhide", async () => {
  await tracker.change(ann, "pin", idOf("ann/app"));
  expect(store.settings(1)).toEqual({ pinned: [idOf("ann/app")], hidden: [] });
  await tracker.change(ann, "unhide", idOf("ann/app"));
  expect(store.settings(1).pinned).toEqual([idOf("ann/app")]);
  await tracker.change(ann, "unpin", idOf("ann/app"));
  expect(store.settings(1)).toEqual({ pinned: [], hidden: [] });
  await tracker.change(ann, "hide", idOf("ann/app"));
  await tracker.change(ann, "unhide", idOf("ann/app"));
  expect(store.settings(1)).toEqual({ pinned: [], hidden: [] });
});

test("a load that finishes after someone's data was dropped doesn't bring it back", async () => {
  let finish = () => {};
  listRepos = (token) =>
    new Promise((resolve) => {
      finish = () => resolve({ repos: repos[token]!, installed: true });
    });
  const loading = tracker.load(ann);
  await new Promise((resolve) => setImmediate(resolve));
  tracker.forget(1);
  finish();
  await loading;
  asked = [];
  const again = tracker.load(ann);
  await new Promise((resolve) => setImmediate(resolve));
  finish();
  await again;
  expect(asked).toContain("list ann 1");
});

test("prune drops data older than five minutes", async () => {
  await tracker.load(ann);
  now += MINUTE;
  await tracker.load(bob);
  expect(tracker.prune()).toBe(0);
  now += 4 * MINUTE;
  expect(tracker.prune()).toBe(1);
});
