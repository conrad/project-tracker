// Registers the GitHub App that people sign in with, and saves its settings to .env.
// GitHub shows the app for approval in the browser, so nothing has to be copied by hand.
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { html } from "hono/html";

const PORT = 4400;
const ORIGIN = `http://localhost:${PORT}`;

export function appManifest(baseUrl: string, name: string) {
  return {
    name,
    url: baseUrl,
    description: "Shows progress on your GitHub projects. Read-only.",
    public: true,
    redirect_url: `${ORIGIN}/registered`,
    callback_urls: [`${baseUrl}/auth/callback`],
    setup_url: `${baseUrl}/setup`,
    setup_on_update: true,
    request_oauth_on_install: false,
    default_events: [],
    default_permissions: {
      metadata: "read",
      contents: "read",
      issues: "read",
      pull_requests: "read",
      checks: "read",
      statuses: "read",
    },
  };
}

export function envFile(app: { client_id: string; client_secret: string; slug: string }): string {
  const values = [app.client_id, app.client_secret, app.slug];
  if (!values.every((value) => /^[\w.-]+$/.test(value)))
    throw new Error("GitHub sent settings in an unexpected form");
  return [
    `GITHUB_APP_CLIENT_ID=${app.client_id}`,
    `GITHUB_APP_CLIENT_SECRET=${app.client_secret}`,
    `GITHUB_APP_SLUG=${app.slug}`,
    `TOKEN_KEY=${randomBytes(32).toString("base64")}`,
    "",
  ].join("\n");
}

function main() {
  if (existsSync(".env")) {
    console.error(".env already exists, so an app is probably registered. Move it away to register another.");
    process.exit(1);
  }
  const state = randomBytes(16).toString("hex");
  const manifest = JSON.stringify(appManifest(ORIGIN, `project-tracker-${randomBytes(3).toString("hex")}`));
  const app = new Hono();
  app.get("/", (c) =>
    c.html(
      html`<!doctype html>
        <html lang="en">
          <title>Register the GitHub App</title>
          <body style="font: 1.1rem system-ui; max-width: 34rem; margin: 15vh auto; padding: 0 1rem">
            <h1>Register the GitHub App</h1>
            <p>
              GitHub will show the app's name, which you can change, and ask you to create it on your account.
            </p>
            <form method="post" action="https://github.com/settings/apps/new?state=${state}">
              <input type="hidden" name="manifest" value="${manifest}" />
              <button style="font: inherit; padding: 0.5rem 1rem">Continue to GitHub</button>
            </form>
          </body>
        </html>`,
    ),
  );
  app.get("/registered", async (c) => {
    const code = c.req.query("code");
    if (c.req.query("state") !== state || !code)
      return c.text("That link isn't from this registration.", 400);
    const response = await fetch(
      `https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`,
      {
        method: "POST",
        headers: { Accept: "application/vnd.github+json", "User-Agent": "project-tracker" },
      },
    );
    if (!response.ok) return c.text(`GitHub answered ${response.status}. Run pnpm register-app again.`, 502);
    writeFileSync(".env", envFile(await response.json()), { mode: 0o600, flag: "wx" });
    console.log("Saved to .env. Now run: pnpm start");
    setTimeout(() => process.exit(0), 500);
    return c.text("Done. Close this tab, then run pnpm start in the terminal.");
  });
  serve({ fetch: app.fetch, port: PORT, hostname: "127.0.0.1" }, () =>
    console.log(`Open ${ORIGIN} in your browser`),
  );
}

if (import.meta.main) main();
