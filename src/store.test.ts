import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createStore, type Store, type Tokens } from "./store.ts";

const DAY = 86_400_000;
const tokens = (name: string): Tokens => ({
  access: `ghu_${name}`,
  accessExpires: 1000,
  refresh: `ghr_${name}`,
  refreshExpires: 2000,
});
const ann = { id: 1, login: "ann" };
const bob = { id: 2, login: "bob" };

let dir: string;
let path: string;
let now: number;
let key: Buffer;
let opened: Store[];
const open = (withKey = key) => {
  const store = createStore({ path, key: withKey, now: () => now });
  opened.push(store);
  return store;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tracker-store-"));
  path = join(dir, "nested", "tracker.db");
  now = 1_000_000;
  key = randomBytes(32);
  opened = [];
});
afterEach(() => {
  for (const store of opened) store.close();
  rmSync(dir, { recursive: true });
});

test("keeps sessions and marks after reopening", () => {
  const first = open();
  const id = first.signIn(ann, tokens("a"));
  first.mark(1, 11, "pinned");
  first.close();
  opened = [];
  const second = open();
  expect(second.session(id)).toMatchObject({ userId: 1, login: "ann", tokens: tokens("a") });
  expect(second.settings(1)).toEqual({ pinned: [11], hidden: [] });
});

test("gives every sign-in its own unguessable session", () => {
  const store = open();
  const ids = [store.signIn(ann, tokens("a")), store.signIn(ann, tokens("b"))];
  expect(new Set(ids).size).toBe(2);
  expect(Buffer.from(ids[0]!, "base64url")).toHaveLength(32);
  expect(store.session(ids[0]!)?.tokens).toEqual(tokens("a"));
  expect(store.session(ids[1]!)?.tokens).toEqual(tokens("b"));
  expect(store.session("nope")).toBeNull();
});

test("files on disk contain neither session IDs nor tokens, and only the owner can read them", () => {
  const store = open();
  const id = store.signIn(ann, tokens("secret"));
  const folder = join(dir, "nested");
  for (const file of readdirSync(folder)) {
    const bytes = readFileSync(join(folder, file));
    for (const secret of [id, "ghu_secret", "ghr_secret"]) expect(bytes.includes(secret)).toBe(false);
    expect(statSync(join(folder, file)).mode & 0o077).toBe(0);
  }
});

test("a session can't be read with another encryption key", () => {
  const id = open().signIn(ann, tokens("a"));
  expect(open(randomBytes(32)).session(id)).toBeNull();
});

test("altered or swapped encrypted tokens are rejected", () => {
  const store = open();
  const a = store.signIn(ann, tokens("a"));
  const b = store.signIn(bob, tokens("b"));
  const db = new DatabaseSync(path);
  db.exec("UPDATE sessions SET tokens = (SELECT tokens FROM sessions WHERE user_id = 2) WHERE user_id = 1");
  db.close();
  expect(store.session(a)).toBeNull();
  expect(store.session(b)).not.toBeNull();
});

test("sessions end after 30 days", () => {
  const store = open();
  const id = store.signIn(ann, tokens("a"));
  now += 30 * DAY - 1;
  expect(store.session(id)).not.toBeNull();
  now += 1;
  expect(store.session(id)).toBeNull();
});

test("expired sessions are removed when someone signs in", () => {
  const store = open();
  store.signIn(ann, tokens("a"));
  now += 31 * DAY;
  store.signIn(bob, tokens("b"));
  const db = new DatabaseSync(path);
  expect(db.prepare("SELECT user_id FROM sessions").all()).toMatchObject([{ user_id: 2 }]);
  db.close();
});

test("saves renewed tokens for one session", () => {
  const store = open();
  const a = store.signIn(ann, tokens("a"));
  const b = store.signIn(ann, tokens("b"));
  store.saveTokens(store.session(a)!.key, tokens("new"));
  expect(store.session(a)?.tokens).toEqual(tokens("new"));
  expect(store.session(b)?.tokens).toEqual(tokens("b"));
});

test("reads the current tokens by session key, until the session ends", () => {
  const store = open();
  const session = store.session(store.signIn(ann, tokens("a")))!;
  store.saveTokens(session.key, tokens("new"));
  expect(store.tokens(session.key)).toEqual(tokens("new"));
  store.signOut(session.key);
  expect(store.tokens(session.key)).toBeNull();
});

test("signing out ends only that session", () => {
  const store = open();
  const a = store.signIn(ann, tokens("a"));
  const b = store.signIn(ann, tokens("b"));
  store.signOut(store.session(a)!.key);
  expect(store.session(a)).toBeNull();
  expect(store.session(b)).not.toBeNull();
});

test("marks belong to one person, and a repo has one mark at a time", () => {
  const store = open();
  store.signIn(ann, tokens("a"));
  store.signIn(bob, tokens("b"));
  store.mark(1, 33, "pinned");
  expect(store.settings(2)).toEqual({ pinned: [], hidden: [] });
  store.mark(1, 33, "hidden");
  expect(store.settings(1)).toEqual({ pinned: [], hidden: [33] });
  store.mark(1, 33, null);
  expect(store.settings(1)).toEqual({ pinned: [], hidden: [] });
});

test("a mark for someone who was just deleted is ignored", () => {
  const store = open();
  store.mark(99, 11, "pinned");
  expect(store.settings(99)).toEqual({ pinned: [], hidden: [] });
});

test("expired sessions can be removed without anyone signing in", () => {
  const store = open();
  store.signIn(ann, tokens("a"));
  expect(store.dropExpired()).toBe(0);
  now += 30 * DAY;
  expect(store.dropExpired()).toBe(1);
});

test("deleting a person removes their sessions and marks, and nobody else's", () => {
  const store = open();
  const a = store.signIn(ann, tokens("a"));
  const b = store.signIn(bob, tokens("b"));
  store.mark(1, 11, "pinned");
  store.mark(2, 22, "pinned");
  store.deleteUser(1);
  expect(store.session(a)).toBeNull();
  expect(store.settings(1)).toEqual({ pinned: [], hidden: [] });
  expect(store.session(b)).not.toBeNull();
  expect(store.settings(2).pinned).toEqual([22]);
});

test("a changed GitHub login is picked up at the next sign-in, and marks stay", () => {
  const store = open();
  const first = store.signIn(ann, tokens("a"));
  store.mark(1, 11, "pinned");
  store.signIn({ id: 1, login: "annie" }, tokens("b"));
  expect(store.session(first)?.login).toBe("annie");
  expect(store.settings(1).pinned).toEqual([11]);
});

test("refuses a key of the wrong length", () => {
  expect(() => open(randomBytes(16))).toThrow("32 bytes");
});
