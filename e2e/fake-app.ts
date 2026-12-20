// The real app with a fake GitHub and made-up repos, for the browser test and for looking at the page.
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createAuth } from "../src/auth.ts";
import { createGitHub } from "../src/github.ts";
import { createApp } from "../src/server.ts";
import { createStore } from "../src/store.ts";
import { createTracker } from "../src/tracker.ts";
import { createFakeGitHub } from "../test/fake-github.ts";

const PORT = 4411;
const baseUrl = `http://localhost:${PORT}`;
const now = Date.now;

const plan = (done: number) => `# Plan

## M0: Foundation
- [x] M0-01: Docs, scaffold and CI

## M1: Local explorer
${[
  "Synthetic session fixtures",
  "Path tree",
  "Path ranking and operations",
  "Conversion view",
  "Database schema",
]
  .map(
    (title, index) =>
      `- [${index < done ? "x" : " "}] M1-0${index + 1}: ${title}${index === 2 ? " ([details](plan/m1-03.md))" : ""}`,
  )
  .join("\n")}
- [ ] M1-06: Sample data (blocked: waiting for access to the dataset)
- [ ] M1-07: Explorer API (needs M1-04, M1-05)
`;

const github = createFakeGitHub(
  [
    {
      id: 1,
      login: "ann",
      repos: [
        {
          name: "path-explorer",
          daysAgo: 0,
          private: true,
          plan: plan(1),
          commits: ["Merge pull request #2", "Add fixtures"],
          factoryRuns: [{ number: 9, title: "Conversion view", label: "factory: waiting on you" }],
          prs: [
            {
              number: 4,
              title: "M1-03: Path ranking and operations",
              branch: "c",
              base: "b",
              plan: plan(3),
              draft: true,
            },
            { number: 3, title: "M1-02: Path tree", branch: "b", plan: plan(2), checks: "FAILURE" },
          ],
        },
        { name: "recipe-box", daysAgo: 2, plan: "## V1: Recipes\n- [x] R1: Import\n- [x] R2: Search\n" },
        { name: "dotfiles", daysAgo: 12, commits: ["Update shell aliases"] },
        { name: "a-repo-with-quite-a-long-name-that-has-to-wrap-somewhere", daysAgo: 20, broken: true },
        { name: "kiosk", daysAgo: 53, prs: [{ number: 1, title: "Bump dependencies", branch: "deps" }] },
        { name: "onebox", daysAgo: 900 },
        { name: "old-blog", daysAgo: 1500 },
      ],
    },
  ],
  now,
);
const store = createStore({
  path: join(mkdtempSync(join(tmpdir(), "tracker-e2e-")), "t.db"),
  key: randomBytes(32),
  now,
});
const auth = createAuth({ fetch: github.fetch, store, now, clientId: "id", clientSecret: "secret", baseUrl });
const tracker = createTracker({
  auth,
  store,
  now,
  github: (token) => createGitHub({ fetch: github.fetch, token }),
});
const app = createApp({
  auth,
  store,
  tracker,
  baseUrl,
  installUrl: "https://github.com/apps/example/installations/new",
  now,
});

serve({
  port: PORT,
  hostname: "127.0.0.1",
  async fetch(request) {
    const response = await app.fetch(request);
    // Stands in for GitHub's approval page, which sends people straight back.
    const location = response.headers.get("location");
    if (!location?.startsWith("https://github.com/login/oauth/authorize")) return response;
    const state = new URL(location).searchParams.get("state");
    const headers = new Headers(response.headers);
    headers.set("location", `${baseUrl}/auth/callback?code=code-ann&state=${state}`);
    return new Response(null, { status: 303, headers });
  },
});
