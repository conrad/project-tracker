import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Auth } from "./auth.ts";
import { GitHubError } from "./errors.ts";
import { accountDeletedPage, dashboardPage, planHelpPage, privacyPage, signInPage } from "./page.ts";
import { SESSION_MS, type Session, type Store } from "./store.ts";
import type { Action, Tracker } from "./tracker.ts";

const SIGN_IN_SECONDS = 600;
const ACTIONS = new Set<string>(["pin", "unpin", "hide", "unhide"] satisfies Action[]);
const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://github.com; base-uri 'none'; frame-ancestors 'none'";

export function createApp(deps: {
  auth: Auth;
  store: Store;
  tracker: Tracker;
  baseUrl: string;
  installUrl: string;
  now: () => number;
}): Hono {
  const { auth, store, tracker, baseUrl, installUrl, now } = deps;
  const host = new URL(baseUrl).host;
  const secure = baseUrl.startsWith("https:");
  // Browsers accept a `__Host-` cookie only over https, from this exact host.
  const prefix = secure ? "__Host-" : "";
  const sessionCookie = `${prefix}session`;
  const signInCookie = `${prefix}sign-in`;
  const cookieOptions = { httpOnly: true, sameSite: "Lax", path: "/", secure } as const;
  const app = new Hono();

  const sessionOf = (c: Context): Session | null => store.session(getCookie(c, sessionCookie) ?? "");
  const home = (c: Context) => c.redirect("/", 303);
  const backToSignIn = (c: Context, message: string) => c.html(signInPage(message), 400);

  app.get("/healthz", (c) => c.text("ok"));

  app.use(async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("Content-Security-Policy", CSP);
    c.header("Referrer-Policy", "same-origin");
    c.header("X-Content-Type-Options", "nosniff");
    // Another website can point its own name at this server, so only answer to ours.
    if (new URL(c.req.url).host !== host) return c.text("Unknown host", 403);
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("origin") !== baseUrl) {
      return c.text("Requests from other sites aren't allowed", 403);
    }
    await next();
  });

  app.get("/", async (c) => {
    const session = sessionOf(c);
    if (!session) return c.html(signInPage(null));
    const state = await tracker.load(session);
    if (state.problem === "signed-out") {
      store.signOut(session.key);
      deleteCookie(c, sessionCookie, cookieOptions);
      return c.html(signInPage("Your GitHub access has expired or was removed. Sign in again to continue."));
    }
    const search = c.req.query("q") ?? "";
    return c.html(dashboardPage({ login: session.login, state, installUrl, now: new Date(now()), search }));
  });

  app.get("/plan-format", (c) => c.html(planHelpPage()));
  app.get("/privacy", (c) => c.html(privacyPage()));

  app.post("/sign-in", (c) => {
    const { url, state, verifier } = auth.begin();
    setCookie(c, signInCookie, `${state}.${verifier}`, { ...cookieOptions, maxAge: SIGN_IN_SECONDS });
    return c.redirect(url, 303);
  });

  app.get("/auth/callback", async (c) => {
    const [state, verifier] = (getCookie(c, signInCookie) ?? "").split(".");
    deleteCookie(c, signInCookie, cookieOptions);
    const { code, state: returned, error } = c.req.query();
    if (error) return backToSignIn(c, "Sign-in was cancelled.");
    if (!state || !verifier || !code || returned !== state) {
      return backToSignIn(c, "That sign-in link has expired. Try again.");
    }
    try {
      const id = await auth.finish(code, verifier);
      setCookie(c, sessionCookie, id, { ...cookieOptions, maxAge: SESSION_MS / 1000 });
      return home(c);
    } catch (problem) {
      if (!(problem instanceof GitHubError)) throw problem;
      console.error(`Sign-in failed: ${problem.message}`);
      return backToSignIn(c, "GitHub couldn't complete the sign-in. Try again.");
    }
  });

  // GitHub returns people here after they choose repos.
  app.get("/setup", async (c) => {
    const session = sessionOf(c);
    if (session) await tracker.load(session, { force: true });
    return home(c);
  });

  app.post("/refresh", async (c) => {
    const session = sessionOf(c);
    if (session) await tracker.load(session, { force: true });
    return home(c);
  });

  app.post("/repos/:id{[0-9]+}/:action", async (c) => {
    const { id, action } = c.req.param();
    if (!ACTIONS.has(action)) return c.notFound();
    const session = sessionOf(c);
    if (session) await tracker.change(session, action as Action, Number(id));
    return home(c);
  });

  app.post("/sign-out", async (c) => {
    const session = sessionOf(c);
    deleteCookie(c, sessionCookie, cookieOptions);
    if (session) {
      tracker.forget(session.userId);
      await auth.signOut(session);
    }
    return home(c);
  });

  app.post("/delete-account", async (c) => {
    const session = sessionOf(c);
    deleteCookie(c, sessionCookie, cookieOptions);
    if (!session) return home(c);
    const signInEnded = await auth.deleteAccount(session);
    tracker.forget(session.userId);
    return c.html(accountDeletedPage(signInEnded));
  });

  app.notFound((c) => c.text("Not found", 404));
  app.onError((error, c) => {
    console.error(error);
    return c.text("Something went wrong. Try again.", 500);
  });

  return app;
}
