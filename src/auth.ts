import { createHash, randomBytes } from "node:crypto";
import { GitHubError, gitHubRequest, readJson } from "./errors.ts";
import type { Session, Store, Tokens } from "./store.ts";

export type Auth = {
  /** Where to send someone to sign in. `state` and `verifier` must come back to finish it. */
  begin(): { url: string; state: string; verifier: string };
  /** Returns the new session's ID. */
  finish(code: string, verifier: string): Promise<string>;
  /** A working GitHub token for the session, renewed first if it's about to expire. */
  accessToken(session: Session): Promise<string>;
  signOut(session: Session): Promise<void>;
  /** Returns whether GitHub confirmed that the app's sign-in is gone. Everything kept here goes either way. */
  deleteAccount(session: Session): Promise<boolean>;
};

const TOKEN_URL = "https://github.com/login/oauth/access_token";
const API = "https://api.github.com";
const RENEW_BEFORE_MS = 5 * 60_000;
/** Errors that mean the person has to sign in again, rather than that the app is set up wrong. */
const SIGN_IN_AGAIN = new Set(["bad_verification_code", "bad_refresh_token"]);

const randomToken = () => randomBytes(32).toString("base64url");

export function createAuth(deps: {
  fetch: typeof fetch;
  store: Store;
  now: () => number;
  clientId: string;
  clientSecret: string;
  baseUrl: string;
}): Auth {
  const { store, now, clientId, clientSecret } = deps;
  const callback = `${deps.baseUrl}/auth/callback`;
  const renewals = new Map<string, Promise<string>>();

  async function requestTokens(fields: Record<string, string>): Promise<Tokens> {
    const response = await gitHubRequest(deps.fetch, TOKEN_URL, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, ...fields }),
    });
    // GitHub reports token errors with HTTP 200.
    const body = (await readJson(response)) as Record<string, unknown>;
    if (typeof body["error"] === "string") {
      const problem = SIGN_IN_AGAIN.has(body["error"]) ? "signed-out" : "failed";
      throw new GitHubError(problem, "GitHub refused the token request");
    }
    const { access_token, expires_in, refresh_token, refresh_token_expires_in } = body;
    if (
      typeof access_token !== "string" ||
      typeof refresh_token !== "string" ||
      typeof expires_in !== "number" ||
      typeof refresh_token_expires_in !== "number"
    ) {
      throw new GitHubError("failed", "GitHub's token answer wasn't in the expected form");
    }
    return {
      access: access_token,
      accessExpires: now() + expires_in * 1000,
      refresh: refresh_token,
      refreshExpires: now() + refresh_token_expires_in * 1000,
    };
  }

  async function renew(key: string, refresh: string): Promise<string> {
    try {
      const tokens = await requestTokens({ grant_type: "refresh_token", refresh_token: refresh });
      if (!store.tokens(key)) {
        await revoke("token", tokens.access).catch(() => {});
        throw new GitHubError("signed-out", "The session ended while its token was being renewed");
      }
      store.saveTokens(key, tokens);
      return tokens.access;
    } catch (error) {
      if (error instanceof GitHubError && error.problem === "signed-out") store.signOut(key);
      throw error;
    }
  }

  async function accessToken({ key }: Session): Promise<string> {
    // Refresh tokens work once, so requests at the same time must share a renewal.
    const renewing = renewals.get(key);
    if (renewing) return renewing;
    const tokens = store.tokens(key);
    if (!tokens) throw new GitHubError("signed-out", "The session has ended");
    if (tokens.accessExpires - now() >= RENEW_BEFORE_MS) return tokens.access;
    const renewal = renew(key, tokens.refresh).finally(() => renewals.delete(key));
    renewals.set(key, renewal);
    return renewal;
  }

  async function revoke(what: "token" | "grant", access: string): Promise<void> {
    await gitHubRequest(deps.fetch, `${API}/applications/${clientId}/${what}`, {
      method: "DELETE",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
        "Content-Type": "application/json",
        "User-Agent": "project-tracker",
      },
      body: JSON.stringify({ access_token: access }),
    });
  }

  return {
    begin() {
      const state = randomToken();
      const verifier = randomToken();
      const url = new URL("https://github.com/login/oauth/authorize");
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: callback,
        state,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
      }).toString();
      return { url: url.href, state, verifier };
    },
    async finish(code, verifier) {
      const tokens = await requestTokens({ code, code_verifier: verifier, redirect_uri: callback });
      const response = await gitHubRequest(deps.fetch, `${API}/user`, {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${tokens.access}`,
          "User-Agent": "project-tracker",
        },
      });
      const user = (await readJson(response)) as { id?: unknown; login?: unknown };
      if (!Number.isSafeInteger(user.id) || typeof user.login !== "string") {
        throw new GitHubError("failed", "GitHub's account answer wasn't in the expected form");
      }
      return store.signIn({ id: user.id as number, login: user.login }, tokens);
    },
    accessToken,
    async signOut(session) {
      const access = (store.tokens(session.key) ?? session.tokens).access;
      store.signOut(session.key);
      // The session is over either way. An unrevoked token expires within 8 hours.
      await revoke("token", access).catch(() => {});
    },
    async deleteAccount(session) {
      try {
        await revoke("grant", await accessToken(session));
        return true;
      } catch (error) {
        if (!(error instanceof GitHubError)) throw error;
        // GitHub had already ended it.
        return error.problem === "signed-out";
      } finally {
        store.deleteUser(session.userId);
      }
    },
  };
}
