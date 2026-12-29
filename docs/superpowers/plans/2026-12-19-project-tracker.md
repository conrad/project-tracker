# Project Tracker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A site where anyone signs in with GitHub and sees, for each active repo they own, what was done last, what's next, plan progress and open PRs.

**Architecture:** A GitHub reader fetches repos, plans and PRs into plain data. Pure functions turn that into a view. A Hono server handles GitHub sign-in, caches each person's data in memory and renders HTML with no browser JavaScript.

**Tech Stack:** Node 26 (runs TypeScript directly, no build step), TypeScript, Hono, built-in SQLite (`node:sqlite`), Vitest, Playwright, oxlint, Prettier, pnpm.

**Spec:** [docs/superpowers/specs/2026-12-18-project-tracker-design.md](../specs/2026-12-18-project-tracker-design.md)

## Global Constraints

- Settings come from the environment: `BASE_URL` (default `http://localhost:4400`), `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_SLUG`, `TOKEN_KEY` (32 bytes, base64), `DATABASE_PATH` (default `data/tracker.db`). A missing one stops startup with its name.
- When `BASE_URL` is `localhost`, the server listens on `127.0.0.1` only.
- GitHub is only read, apart from exchanging, renewing and revoking the app's own tokens.
- Tokens and session IDs never appear in logs, pages or error messages. In the database, tokens are encrypted (AES-256-GCM) and session IDs are SHA-256 hashes.
- Every read of stored or cached data is by the user ID in the session, never by anything in the request.
- Repo data stays in memory, at most five minutes, and is never saved.
- All repo text is escaped. Only `https:` links are clickable.
- Missing or unreadable data is shown as such, never guessed.
- Tests never contact GitHub or use real private repo data. Saved responses use made-up repos.
- `pnpm check` = `tsc --noEmit`, `oxlint`, `prettier --check .` and `vitest run`. It passes before every commit.
- Tick the task in `docs/plan.md` in the commit that finishes it.

## Review Focus

1. A plan that shows example checkboxes inside a fenced code block: they aren't tasks. (Task 1)
2. A plan with Windows line endings or `[X]`: parsed the same as any other. (Task 1)
3. A PR from a fork that ticks boxes: listed as a PR, but doesn't change progress. (Task 2)
4. A repo with no commits (two exist today): shows "No commits yet", not an error. (Tasks 2, 5)
5. Two tabs opened together after the GitHub token expires: refresh tokens are single use, so it's renewed once and both tabs load. (Task 4)

---

### Task 1: Plan parser

**Files:** Create `package.json`, `pnpm-lock.yaml`, `tsconfig.json`, `.gitignore`, `.prettierrc.json`, `mise.toml` (node 26), `src/plan.ts`. Test: `src/plan.test.ts`.

**Interfaces:** Produces:

```ts
type PlanTask = {
  id: string | null;
  title: string;            // without ID, link or annotations; backticks removed
  done: boolean;
  needs: string[];
  blocked: string | null;
  detailsPath: string | null; // as written in the link
  line: number;             // 1-based
};
type Milestone = { title: string; tasks: PlanTask[] };
type Plan = { milestones: Milestone[]; warnings: { line: number; message: string }[] };
function parsePlan(text: string): Plan;
```

- [ ] **Step 1: Set up the project.** `tsconfig.json`: `strict`, `noUncheckedIndexedAccess`, `erasableSyntaxOnly`, `allowImportingTsExtensions`, `noEmit`, `module: nodenext`. Scripts: `start` (`node src/main.ts`), `check`, `test`, `e2e`.
- [ ] **Step 2: Write failing tests**, named for the behavior:
  - The spec's example plan gives milestones `M0: Foundation` and `M1: Local explorer` with 1 and 4 tasks. `M1-02` has title `Path tree` and detailsPath `plan/m1/m1-02-path-tree.md`. `M1-03` has needs `["M1-02"]`. `M1-04` has blocked `waiting on pricing`.
  - `- [ ] A1: X (needs A2, A3) (blocked: cost (Q3))` gives both annotations, in either order, and blocked `cost (Q3)`.
  - `##` headings with no tasks are dropped. `###` headings and prose don't end a milestone.
  - Indented checkboxes and checkboxes inside ``` or `~~~` fences are ignored.
  - `\r\n` text and `[X]` give the same result as `\n` and `[x]`.
  - IDs may be `0`, `S` or `M1-02a`: `[A-Za-z0-9][\w.-]*` followed by `: `.
  - A task before any `##` goes in a milestone titled `Tasks`.
  - Warnings, each with its line: `Task has no ID` (still counted), `Duplicate ID M1-01` (on the second), `Unknown ID M9-09 in needs`. No tasks at all: line 1, `No tasks found`.
- [ ] **Step 3: Run `pnpm test`.** Expected: FAIL, `parsePlan` missing.
- [ ] **Step 4: Implement `parsePlan`** line by line, no Markdown library. Strip the link and annotations from the end of the line repeatedly, matching balanced parentheses.
- [ ] **Step 5: Run `pnpm check`.** Expected: PASS. Commit `T1-01: Plan parser`.

### Task 2: Progress rules

**Files:** Create `src/model.ts`, `src/project.ts`, `src/select.ts`, `src/dates.ts`. Test: `src/project.test.ts`, `src/select.test.ts`, `src/dates.test.ts`.

**Interfaces:** Consumes `parsePlan`. Produces:

```ts
// model.ts: data from GitHub. Dates are ISO strings.
type Commit = { headline: string; date: string; url: string };
type PlanFile = { text: string; lineDates: (string | null)[] }; // lineDates[line - 1]
type PullRequest = {
  number: number; title: string; url: string; isDraft: boolean;
  checks: "passing" | "failing" | "pending" | null;
  base: string; head: string; fromFork: boolean;
  headCommit: Commit | null; plan: PlanFile | null;
};
type RepoSummary = {
  nameWithOwner: string; name: string; url: string; pushedAt: string | null;
  isPrivate: boolean; defaultBranch: string | null; openPrCount: number;
};
type RepoDetail = {
  commits: Commit[]; plan: PlanFile | null; planProblem: string | null; prs: PullRequest[];
};

// project.ts
type TaskState = "done" | "in-review" | "blocked" | "waiting" | "ready";
type TaskView = {
  id: string | null; title: string; state: TaskState;
  pr: { number: number; url: string } | null;  // in-review only
  reason: string | null;                       // blocked only
  waitingOn: string[]; doneAt: string | null; detailsUrl: string | null;
};
type Progress = { done: number; inReview: number; total: number };
type MilestoneView = { title: string; tasks: TaskView[]; progress: Progress };
type ProjectView = {
  repo: RepoSummary;
  milestones: MilestoneView[];              // empty when there's no plan
  current: MilestoneView | null; overall: Progress | null;
  last: { text: string; date: string; url: string | null } | null;
  next: { task: TaskView } | { none: string } | null; // null when there's no plan
  prs: PullRequest[]; prCount: number; commits: Commit[];
  notices: string[];                        // "No docs/plan.md", plan warnings with line numbers
};
function buildProject(repo: RepoSummary, detail: RepoDetail): ProjectView;

// select.ts
type Settings = { pinned: string[]; hidden: string[] }; // nameWithOwner
function selectRepos(repos: RepoSummary[], settings: Settings, now: Date):
  { active: RepoSummary[]; quiet: RepoSummary[]; other: RepoSummary[]; hidden: RepoSummary[] };

// dates.ts
function relativeDate(iso: string, now: Date): string;
```

- [ ] **Step 1: Write failing `project.test.ts`** with a small builder for repos and PRs:
  - Each state in the spec's order, including: ticked on main beats in review; `blocked` beats `waiting`; a `needs` that is in review doesn't make a task wait.
  - Stack `main ← a (#2) ← b (#3) ← c (#4)` where b and c tick M1-02: M1-02 is in review with PR **3**. Depth is the number of `base` hops to the default branch; ties go to the lower number; a base loop terminates.
  - `fromFork: true` PR that ticks a task: the task stays ready and the PR is still in `prs`.
  - A task only in an open PR's plan is added to the milestone with the same title, else in a new milestone at the end, and is counted. If two PRs have it, it's added once.
  - Tasks match by ID; a task without an ID matches by title.
  - `current` is the first milestone with a task neither done nor in review; otherwise the last one not fully done; otherwise the last.
  - `last` is the newest `doneAt` among done and in-review tasks, ties to the later task, text `M1-02 Path tree`. With nothing ticked it's the newest of `commits` and PR `headCommit`s.
  - `next` with nothing ready: `All tasks are done`, `Remaining tasks are in review`, or `Remaining tasks are blocked or waiting`.
  - No plan on the default branch but one on a PR branch: that plan is used and there's no notice. No plan anywhere: notice `No docs/plan.md`, `overall` null.
  - `planProblem` is shown as a notice. A warning reads `docs/plan.md line 7: Duplicate ID M1-01`.
  - `detailsUrl` resolves against `{repo.url}/blob/{branch}/docs/`. Absolute `https:` links are kept; `javascript:` and `http:` give null.
  - No commits and null `defaultBranch`: `last` is null, notice `No commits yet` only.
- [ ] **Step 2: Write failing `select.test.ts` and `dates.test.ts`:** exactly 30 days is active and exactly 90 is quiet; pins come first, then newest push; a pinned 2019 repo is active; hidden beats pinned; null `pushedAt` goes to `other`. Dates: `today`, `yesterday`, `18 days ago`, `7 weeks ago` (from 30 days), `5 months ago` (from 90), `2 years ago`, by local calendar day.
- [ ] **Step 3: Run `pnpm test`.** Expected: FAIL, modules missing.
- [ ] **Step 4: Implement** the four files. No I/O and no `Date.now()`.
- [ ] **Step 5: Run `pnpm check`.** Expected: PASS. Commit `T1-02: Progress rules`.

### Task 3: Store

**Files:** Create `src/store.ts`. Test: `src/store.test.ts`.

**Interfaces:** Consumes `Settings`. Produces:

```ts
type Tokens = { access: string; accessExpires: number; refresh: string; refreshExpires: number }; // ms
type Session = { key: string; userId: number; login: string; tokens: Tokens }; // key = hash of the ID
type Store = {
  signIn(user: { id: number; login: string }, tokens: Tokens): string; // returns the session ID for the cookie
  session(id: string): Session | null;
  saveTokens(key: string, tokens: Tokens): void;
  signOut(key: string): void;
  settings(userId: number): Settings;
  mark(userId: number, repo: string, mark: "pinned" | "hidden" | null): void;
  deleteUser(userId: number): void;
  close(): void;
};
function createStore(options: { path: string; key: Buffer; now: () => number }): Store;
```

- [ ] **Step 1: Write failing tests:** data survives reopening; the raw file contains neither the session ID nor the tokens; a wrong key or altered ciphertext gives a null session; a session ends after 30 days and is deleted; one person's marks never appear in another's; hiding a pinned repo replaces the pin; `deleteUser` removes marks and every session of that person only; a login rename updates on sign-in; the file is mode `0600`.
- [ ] **Step 2: Run `pnpm test`.** Expected: FAIL, module missing.
- [ ] **Step 3: Implement** with tables `users`, `sessions`, `marks`, foreign keys with cascade, and WAL. Bind the session key into the encryption as additional data.
- [ ] **Step 4: Run `pnpm check`.** Expected: PASS. Commit `T1-03: Store`.

### Task 4: GitHub sign-in

**Files:** Create `src/errors.ts`, `src/auth.ts`. Test: `src/auth.test.ts`.

**Interfaces:** Consumes `Store`. Produces:

```ts
// errors.ts
type GitHubProblem = "signed-out" | "offline" | "rate-limited" | "failed";
class GitHubError extends Error { problem: GitHubProblem }
// auth.ts
type Auth = {
  begin(): { url: string; state: string; verifier: string };
  finish(code: string, verifier: string): Promise<string>; // session ID
  accessToken(session: Session): Promise<string>;          // renews when under 5 minutes remain
  signOut(session: Session): Promise<void>;
  deleteAccount(session: Session): Promise<void>;
};
function createAuth(deps: {
  fetch: typeof fetch; store: Store; now: () => number;
  clientId: string; clientSecret: string; baseUrl: string;
}): Auth;
```

- [ ] **Step 1: Write failing tests** against a fake GitHub:
  - `begin` gives `https://github.com/login/oauth/authorize` with `client_id`, `redirect_uri` `{baseUrl}/auth/callback`, `state`, an S256 `code_challenge` that matches the verifier, and no reuse between calls.
  - `finish` exchanges the code with its verifier, reads `GET /user`, and stores the numeric ID and login.
  - GitHub reports token errors with HTTP 200 and an `error` field: these throw `signed-out`.
  - `accessToken` returns the current token, or renews and saves both new tokens. Two calls at once renew once. `bad_refresh_token` ends the session and throws `signed-out`. A network failure keeps the session and throws `offline`.
  - `signOut` deletes the session even if revoking fails. It revokes with `DELETE /applications/{client_id}/token`.
  - `deleteAccount` revokes with `DELETE /applications/{client_id}/grant`, using a renewed token if needed, then deletes the person. If GitHub can't be reached it still deletes the person.
  - No thrown message contains a token, code or the client secret.
- [ ] **Step 2: Run `pnpm test`.** Expected: FAIL, modules missing.
- [ ] **Step 3: Implement.** 15-second timeout on every request.
- [ ] **Step 4: Run `pnpm check`.** Expected: PASS. Commit `T1-04: GitHub sign-in`.

### Task 5: GitHub reader

**Files:** Create `src/github.ts`. Test: `src/github.test.ts`.

**Interfaces:** Consumes `model.ts`, `errors.ts`. Produces:

```ts
type GitHub = {
  listRepos(userId: number): Promise<{ repos: RepoSummary[]; installed: boolean }>;
  readRepo(repo: RepoSummary): Promise<RepoDetail>;
};
function createGitHub(deps: { fetch: typeof fetch; token: string }): GitHub;
```

- [ ] **Step 1: Write failing tests** with a fake `fetch` and made-up repos:
  - `listRepos` reads `GET /user/installations` and `GET /user/installations/{id}/repositories`, all pages at 100 each. It keeps only repos whose `owner.id` is `userId` and that aren't forks or archived. No installation on the person's own account gives `installed: false`.
  - `readRepo` returns commits, PRs, plan text, and `lineDates` expanded from blame ranges.
  - A response with data plus `NOT_FOUND` errors whose path ends in `file` is a repo without a plan, not a failure. Any other GraphQL error throws `failed`.
  - A null `defaultBranchRef` gives empty commits and a null plan.
  - Check states: `SUCCESS` is passing; `FAILURE` and `ERROR` failing; `PENDING` and `EXPECTED` pending; no rollup null.
  - A truncated or binary plan gives planProblem `docs/plan.md is too large or isn't text`.
  - PR branches whose plan blob has the same `oid` as the default branch share its `PlanFile` and make no extra blame request. Fork PRs never have their plan read.
  - HTTP 401 is `signed-out`, a rejected fetch or 15-second timeout `offline`, 403 or 429 with a rate-limit header or message `rate-limited`, anything else `failed`. No error message contains the token.
- [ ] **Step 2: Run `pnpm test`.** Expected: FAIL, module missing.
- [ ] **Step 3: Implement.** One GraphQL query per repo gets 10 commits, the plan blob's `oid`, and up to 50 open PRs, newest first, with `headRef.target { file(path: "docs/plan.md") statusCheckRollup { state } }`. A second gets text and `blame(path: "docs/plan.md")` for each distinct plan blob.
- [ ] **Step 4: Run `pnpm check`.** Expected: PASS.
- [ ] **Step 5: Try `readRepo` on real repos** with a throwaway script using `gh auth token`, printing counts only. Expected: agent-bisect has a plan, ai-projects has no commits, no errors. Commit `T1-05: GitHub reader`.

### Task 6: Loading

**Files:** Create `src/tracker.ts`. Test: `src/tracker.test.ts`.

**Interfaces:** Consumes `Auth`, `Store`, `GitHub`, `selectRepos`. Produces:

```ts
type Snapshot = {
  loadedAt: number; installed: boolean; repos: RepoSummary[];
  details: Map<string, { detail: RepoDetail } | { error: string }>; // by nameWithOwner
};
type TrackerState = { snapshot: Snapshot | null; settings: Settings; problem: GitHubProblem | null };
type Action = "pin" | "unpin" | "hide" | "unhide";
type Tracker = {
  load(session: Session, options?: { force?: boolean }): Promise<TrackerState>;
  change(session: Session, action: Action, repo: string): void;
  forget(userId: number): void;
};
function createTracker(deps: {
  auth: Auth; store: Store; github: (token: string) => GitHub; now: () => number;
}): Tracker;
```

- [ ] **Step 1: Write failing tests:**
  - A second `load` within five minutes makes no requests; `force` does; two at once share one. Older data is dropped from memory.
  - Two people loading at once each get only their own repos, and `change` affects only the caller.
  - Details are read for active and quiet repos only, at most six at a time.
  - One failing `readRepo` is stored as `error` and the others still load. `signed-out`, `offline` and `rate-limited` fail the whole load.
  - A failed forced load returns the data still in memory with its old `loadedAt`, plus `problem`. `signed-out` returns no data.
  - Pinning an older repo with no detail reads just that repo on the next `load`. `change` ignores names not in that person's snapshot.
  - A load that finishes after `forget` doesn't put the data back.
- [ ] **Step 2: Run `pnpm test`.** Expected: FAIL, module missing.
- [ ] **Step 3: Implement.** Views are never cached.
- [ ] **Step 4: Run `pnpm check`.** Expected: PASS. Commit `T1-06: Loading`.

### Task 7: Page and server

**Files:** Create `src/page.ts`, `src/styles.ts`, `src/server.ts`, `src/config.ts`, `src/main.ts`, `scripts/register-app.ts`, `README.md`, `CLAUDE.md`, `playwright.config.ts`, `e2e/fake-app.ts`, `e2e/tracker.spec.ts`. Test: `src/page.test.ts`, `src/server.test.ts`, `src/config.test.ts`.

**Interfaces:** Consumes everything above. Produces:

```ts
function dashboardPage(options: { login: string; state: TrackerState; installUrl: string; now: Date; search: string }): string;
function signInPage(notice: string | null): string;
function planHelpPage(): string;
function privacyPage(): string;
function createApp(deps: { auth: Auth; store: Store; tracker: Tracker; baseUrl: string; installUrl: string; now: () => number }): Hono;
```

- [ ] **Step 1: Write failing page tests:**
  - Cards follow the spec's layout: name linked to GitHub, private label, current milestone, bar, count (done plus in review, over total), Last, Next, PRs.
  - The bar has `role="img"` and a label such as `3 done, 2 in review, 21 total`, with a separate lighter segment for in review.
  - PR title `<script>alert(1)</script>` appears escaped.
  - Seven PRs show five, then `and 2 more` linking to the repo's pull requests. Labels `Draft` and `Checks failing`.
  - An expanded card (`<details>`) has all milestones and tasks with their states, overall progress and recent commits.
  - Quiet repos are one line. A repo with an error says `Couldn't load` and the reason; the rest still appear.
  - `Find a repo` searches `other` and `hidden`, with Pin and Unhide buttons.
  - Problems: `offline` "Can't reach GitHub."; `rate-limited` "GitHub's request limit is used up. Try again later."; `failed` "GitHub returned an error." With data in memory, also `Showing data from {time}.`
  - Not installed: a `Choose repos` button to `installUrl`. No active repos: `No repos pushed in the last 30 days. Pin one below.`
  - `No docs/plan.md` links to `/plan-format`, which shows the spec's example and rules.
- [ ] **Step 2: Write failing server tests** with Hono's `app.request`:
  - `GET /` signed out is the sign-in page; signed in, the dashboard. `GET /plan-format` and `GET /privacy` are public. `GET /healthz` is `ok` for any host.
  - `POST /sign-in` sets a 10-minute sign-in cookie and redirects to GitHub. `GET /auth/callback` with a missing, reused or different `state`, or `error=access_denied`, makes no token request and returns to sign-in with a message.
  - A successful callback sets a new session cookie and clears the sign-in cookie. Cookies are `HttpOnly; SameSite=Lax; Path=/`, and with an `https` base URL also `Secure` with the `__Host-` prefix.
  - `GET /setup`, where GitHub returns after choosing repos, forces a reload and redirects to `/`.
  - `POST /refresh`, `/sign-out`, `/delete-account` and `/repos/:owner/:name/:action` redirect with 303 and, signed out, change nothing. An unknown action is 404.
  - A `Host` that isn't `BASE_URL`'s is 403. A POST whose `Origin` isn't `BASE_URL` is 403.
  - Two sessions: neither response contains the other's login, repos or pins.
  - Every page has `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin` and the CSP `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://github.com; base-uri 'none'; frame-ancestors 'none'`.
- [ ] **Step 3: Run `pnpm test`.** Expected: FAIL, modules missing.
- [ ] **Step 4: Implement**, using Hono's `html` helper for escaping. Light and dark follow the system. A port in use gives a one-line message and exit code 1.
- [ ] **Step 5: Write `scripts/register-app.ts`** (`pnpm register-app`): serves one local page that sends GitHub an app manifest, receives the code, exchanges it at `POST /app-manifests/{code}/conversions`, and writes a git-ignored `.env` (mode `0600`) with the credentials and a new `TOKEN_KEY`. It refuses to overwrite `.env` and never prints a secret. Permissions: `contents`, `pull_requests`, `checks`, `statuses`, `metadata`, all `read`. Public, no webhook, callback `{BASE_URL}/auth/callback`, setup URL `{BASE_URL}/setup` with redirect on update.
- [ ] **Step 6: Write and run the browser test** against `e2e/fake-app.ts` (fake GitHub, made-up repos): sign in, expand a card, pin a repo from search and see it first, hide it and bring it back, refresh, sign out. Check no horizontal scrolling at 390 px. Run `pnpm e2e`. Expected: PASS. Look at light and dark screenshots.
- [ ] **Step 7: Run `pnpm check`.** Expected: PASS. Commit `T1-07: Page and server`.

### Task 8: Check with real accounts

- [ ] **Step 1:** Matt runs `pnpm register-app` and approves it in the browser.
- [ ] **Step 2:** Matt signs in. Compare three repos with GitHub, and confirm public repos that weren't shared don't appear.
- [ ] **Step 3:** Sign in with a second GitHub account in a private window. Neither account sees the other's repos or pins. Try sign out and "Delete my data" with it.
- [ ] **Step 4:** Fix what this finds, test first. Commit `T1-08: Real account check`.

### Task 9: Go public

- [ ] **Step 1:** Compare hosting options with current prices for one small Node server with a persistent disk. Matt picks one and the web address.
- [ ] **Step 2:** Write the deployment steps as a new plan, including a separate GitHub App for production, backups and secrets.

### Task 10: agent-bisect plan

**Files:** Modify `docs/plan.md` in `conrad/agent-bisect`, in a separate worktree.

- [ ] **Step 1:** Under each step's milestone heading, add one unindented checkbox line above the numbered steps, using the existing step numbers as IDs: `- [ ] S: Feasibility spike`, `- [ ] 0: Project scaffold`. Leave every other line as it is. All are unticked: step S still needs Matt's review of its recommendation.
- [ ] **Step 2:** Run `parsePlan` on the result. Expected: no warnings, one task per step.
- [ ] **Step 3:** Commit on branch `plan-checklist`. Ask Matt before pushing and opening the PR.

### Task 11: flow-lens plan

**Files:** Modify `scripts/tasks.mjs`, `scripts/tasks.test.mjs`, `docs/plan/README.md`, `.claude/skills/next-task/SKILL.md` in `conrad/flow-lens`. Create (generated) `docs/plan.md`.

flow-lens has a tall stack of open PRs and uncommitted work in its main folder. Use a separate worktree, never that folder, and ask Matt when to base this: on the top of the stack, or on main once it has merged.

**Interfaces:** Produces `renderPlan(tasks, milestoneNames): string` and `pnpm tasks --write`.

- [ ] **Step 1: Write failing tests:** `built` becomes `[x]`; dependencies become `(needs M1-01)`; `blocked` becomes `(blocked: see details)`; each task links to its file; milestone names come from the table in `docs/plan/README.md`; the file starts with a comment saying it's generated; `--check` fails when `docs/plan.md` is out of date.
- [ ] **Step 2:** Run the tests. Expected: FAIL, `renderPlan` missing.
- [ ] **Step 3:** Implement, generate the file, and add `pnpm tasks --write` to the next-task skill where it sets a status.
- [ ] **Step 4:** Run `pnpm check` there, and `parsePlan` on the result. Expected: PASS, 21 tasks, no warnings.
- [ ] **Step 5:** Commit on branch `plan-file`. Ask Matt before pushing and opening the PR.
