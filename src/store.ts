import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Settings } from "./select.ts";

/** GitHub tokens, with expiry times in milliseconds. */
export type Tokens = { access: string; accessExpires: number; refresh: string; refreshExpires: number };
/** `key` identifies the session in the store. It can't be used to sign in. */
export type Session = { key: string; userId: number; login: string; tokens: Tokens };
export type Store = {
  /** Returns the session ID for the cookie. It's never stored, only its hash. */
  signIn(user: { id: number; login: string }, tokens: Tokens): string;
  session(id: string): Session | null;
  /** The session's current tokens, which can be newer than those in a `Session` read earlier. */
  tokens(key: string): Tokens | null;
  saveTokens(key: string, tokens: Tokens): void;
  signOut(key: string): void;
  settings(userId: number): Settings;
  mark(userId: number, repoId: number, mark: "pinned" | "hidden" | null): void;
  deleteUser(userId: number): void;
  /** Removes sessions past their 30 days, and returns how many. */
  dropExpired(): number;
  close(): void;
};

export const SESSION_MS = 30 * 86_400_000;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, login TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS sessions (
    key TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    tokens BLOB NOT NULL,
    expires INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
  CREATE TABLE IF NOT EXISTS marks (
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    repo_id INTEGER NOT NULL,
    mark TEXT NOT NULL CHECK (mark IN ('pinned', 'hidden')),
    PRIMARY KEY (user_id, repo_id)
  ) STRICT;
`;

const hash = (id: string) => createHash("sha256").update(id).digest("hex");

/** AES-256-GCM, stored as nonce, tag, ciphertext. The session key is bound in, so rows can't be swapped. */
function encrypt(tokens: Tokens, key: Buffer, sessionKey: string): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce).setAAD(Buffer.from(sessionKey));
  const body = Buffer.concat([cipher.update(JSON.stringify(tokens), "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]);
}

function decrypt(data: Uint8Array, key: Buffer, sessionKey: string): Tokens | null {
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12), { authTagLength: 16 })
      .setAAD(Buffer.from(sessionKey))
      .setAuthTag(data.subarray(12, 28));
    const text = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
    return JSON.parse(text) as Tokens;
  } catch {
    return null;
  }
}

export function createStore(options: { path: string; key: Buffer; now: () => number }): Store {
  const { path, key, now } = options;
  if (key.length !== 32) throw new Error("The encryption key must be 32 bytes");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // SQLite gives its other files the same permissions as this one.
  closeSync(openSync(path, "a", 0o600));
  chmodSync(path, 0o600);
  const db = new DatabaseSync(path, { timeout: 5000 });
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);

  const saveUser = db.prepare(
    "INSERT INTO users (id, login) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET login = excluded.login",
  );
  const addSession = db.prepare("INSERT INTO sessions (key, user_id, tokens, expires) VALUES (?, ?, ?, ?)");
  const dropOldSessions = db.prepare("DELETE FROM sessions WHERE expires <= ?");
  const findSession = db.prepare(
    "SELECT user_id, login, tokens FROM sessions JOIN users ON users.id = user_id WHERE key = ? AND expires > ?",
  );
  const findTokens = db.prepare("SELECT tokens FROM sessions WHERE key = ? AND expires > ?");
  const updateTokens = db.prepare("UPDATE sessions SET tokens = ? WHERE key = ?");
  const dropSession = db.prepare("DELETE FROM sessions WHERE key = ?");
  const findMarks = db.prepare("SELECT repo_id, mark FROM marks WHERE user_id = ? ORDER BY repo_id");
  // Adds nothing for a person who was deleted in the meantime.
  const saveMark = db.prepare(
    `INSERT INTO marks (user_id, repo_id, mark) SELECT id, ?, ? FROM users WHERE id = ?
     ON CONFLICT DO UPDATE SET mark = excluded.mark`,
  );
  const dropMark = db.prepare("DELETE FROM marks WHERE user_id = ? AND repo_id = ?");
  const dropUser = db.prepare("DELETE FROM users WHERE id = ?");

  return {
    signIn(user, tokens) {
      const id = randomBytes(32).toString("base64url");
      const sessionKey = hash(id);
      dropOldSessions.run(now());
      saveUser.run(user.id, user.login);
      addSession.run(sessionKey, user.id, encrypt(tokens, key, sessionKey), now() + SESSION_MS);
      return id;
    },
    session(id) {
      const sessionKey = hash(id);
      const row = findSession.get(sessionKey, now()) as
        { user_id: number; login: string; tokens: Uint8Array } | undefined;
      const tokens = row && decrypt(row.tokens, key, sessionKey);
      return tokens ? { key: sessionKey, userId: row.user_id, login: row.login, tokens } : null;
    },
    tokens(sessionKey) {
      const row = findTokens.get(sessionKey, now()) as { tokens: Uint8Array } | undefined;
      return row ? decrypt(row.tokens, key, sessionKey) : null;
    },
    saveTokens(sessionKey, tokens) {
      updateTokens.run(encrypt(tokens, key, sessionKey), sessionKey);
    },
    signOut(sessionKey) {
      dropSession.run(sessionKey);
    },
    settings(userId) {
      const rows = findMarks.all(userId) as { repo_id: number; mark: string }[];
      const marked = (mark: string) => rows.filter((row) => row.mark === mark).map((row) => row.repo_id);
      return { pinned: marked("pinned"), hidden: marked("hidden") };
    },
    mark(userId, repoId, mark) {
      if (mark === null) dropMark.run(userId, repoId);
      else saveMark.run(repoId, mark, userId);
    },
    deleteUser(userId) {
      dropUser.run(userId);
    },
    dropExpired() {
      return Number(dropOldSessions.run(now()).changes);
    },
    close() {
      db.close();
    },
  };
}
