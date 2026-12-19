# Project Tracker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A private local page showing, for each active GitHub repo, what was done last, what's next, plan progress and open PRs.

**Architecture:** A GitHub reader fetches repos, plans and PRs into plain data. Pure functions turn that into a view. A Hono server caches the data and renders HTML with no browser JavaScript.

**Tech Stack:** Node 26 (runs TypeScript directly, no build step), TypeScript, Hono, Vitest, Playwright, oxlint, Prettier, pnpm.

**Spec:** [docs/superpowers/specs/2026-12-18-project-tracker-design.md](../specs/2026-12-18-project-tracker-design.md)

## Global Constraints

- Server listens on `127.0.0.1` only, port 4400 (`PORT` overrides).
- GitHub is only read: GraphQL queries, never mutations.
- The token comes from `gh auth token`. It is never written to disk, logged or put in a page or error message.
- Pins, hidden repos and last loaded data live in `~/.local/share/project-tracker/` (`PROJECT_TRACKER_DATA_DIR` overrides), files mode `0600`.
- All repo text is escaped. Only `https:` links are clickable.
- Missing or unreadable data is shown as such, never guessed.
- Tests never contact GitHub or use real private repo data. Saved responses use made-up repos.
- `pnpm check` = `tsc --noEmit`, `oxlint`, `prettier --check .` and `vitest run`. It passes before every commit.
- Tick the task in `docs/plan.md` in the commit that finishes it.

## Review Focus

1. A plan that shows example checkboxes inside a fenced code block: they aren't tasks. (Task 1)
2. A plan with Windows line endings or `[X]`: parsed the same as any other. (Task 1)
3. A PR from a fork that ticks boxes: listed as a PR, but doesn't change progress. (Task 2)
4. A repo with no commits (two exist today): shows "No commits yet", not an error. (Tasks 2, 3)
5. A damaged settings or cache file: the app starts, keeps the bad file as `*.bad`, and says so. (Task 4)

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

### Task 3: GitHub reader

**Files:** Create `src/github.ts`, `test/fixtures/github/*.json`. Test: `src/github.test.ts`.

**Interfaces:** Consumes `model.ts`. Produces:

```ts
type GitHubProblem = "no-gh" | "signed-out" | "offline" | "rate-limited" | "failed";
class GitHubError extends Error { problem: GitHubProblem }
type GitHub = {
  listRepos(): Promise<RepoSummary[]>;
  readRepo(repo: RepoSummary): Promise<RepoDetail>;
};
function createGitHub(deps: { fetch: typeof fetch; token: () => Promise<string> }): GitHub;
function ghToken(): Promise<string>; // execFile("gh", ["auth", "token"])
```

- [ ] **Step 1: Write failing tests** with a fake `fetch` returning fixtures:
  - `listRepos` follows pages (115 repos exist, 100 per page), and asks for `ownerAffiliations: OWNER, isFork: false, isArchived: false`.
  - `readRepo` returns commits, PRs, plan text, and `lineDates` expanded from blame ranges.
  - A response with data plus `NOT_FOUND` errors whose path ends in `file` is a repo without a plan, not a failure. Any other GraphQL error throws `failed`.
  - A null `defaultBranchRef` gives empty commits and a null plan.
  - Check states: `SUCCESS` is passing; `FAILURE` and `ERROR` failing; `PENDING` and `EXPECTED` pending; no rollup null.
  - A truncated or binary plan gives planProblem `docs/plan.md is too large or isn't text`.
  - PR branches whose plan blob has the same `oid` as the default branch share its `PlanFile` and make no extra blame request.
  - HTTP 401 is `signed-out`, a rejected fetch or 15-second timeout `offline`, 403 or 429 with a rate-limit message `rate-limited`. No error message contains the token. Missing `gh` is `no-gh`; `gh` exiting non-zero is `signed-out`.
- [ ] **Step 2: Run `pnpm test`.** Expected: FAIL, module missing.
- [ ] **Step 3: Implement.** One query per repo gets 10 commits, the plan blob's `oid`, and up to 50 open PRs, newest first, with `headRef.target { file(path: "docs/plan.md") statusCheckRollup { state } }`. A second query gets text and `blame(path: "docs/plan.md")` for each distinct plan blob, skipping fork PRs. `checks` comes from the rollup state.
- [ ] **Step 4: Run `pnpm check`.** Expected: PASS.
- [ ] **Step 5: Try it on the real account** with a throwaway command that prints counts only. Expected: repos listed, agent-bisect has a plan, ai-projects has no commits, no errors. Commit `T1-03: GitHub reader`.

### Task 4: Stored settings and loading

**Files:** Create `src/store.ts`, `src/tracker.ts`. Test: `src/store.test.ts`, `src/tracker.test.ts`.

**Interfaces:** Consumes `GitHub`, `Settings`, `selectRepos`. Produces:

```ts
type Snapshot = {
  version: 1; loadedAt: string; repos: RepoSummary[];
  details: Record<string, { detail: RepoDetail } | { error: string }>; // by nameWithOwner
};
// store.ts
type Store = {
  settings(): Promise<Settings>; saveSettings(s: Settings): Promise<void>;
  snapshot(): Promise<Snapshot | null>; saveSnapshot(s: Snapshot): Promise<void>;
  problems(): string[];
};
function createStore(dir: string): Store;
// tracker.ts
type TrackerState = {
  snapshot: Snapshot | null; settings: Settings;
  problem: GitHubProblem | null; storeProblems: string[];
};
type Tracker = {
  load(options?: { force?: boolean }): Promise<TrackerState>;
  change(action: "pin" | "unpin" | "hide" | "unhide", repo: string): Promise<void>;
};
function createTracker(deps: { github: GitHub; store: Store; now: () => Date }): Tracker;
```

- [ ] **Step 1: Write failing tests:**
  - Store: round-trips both files; creates the directory; files are `0600`; writes through a temporary file and rename; a damaged or wrong-version file is renamed `*.bad`, gives the default, and adds a problem.
  - Tracker: a second `load` within five minutes makes no requests; `force` does; two simultaneous loads share one.
  - Details are read for active and quiet repos only, at most six at a time.
  - One failing `readRepo` is stored as `error` and the others still load. `signed-out`, `offline` and `rate-limited` from any repo fail the whole load instead.
  - A failed load returns the previous snapshot with its old `loadedAt` and the `problem`.
  - Pinning an older repo with no detail reads just that repo on the next `load`. `change` ignores names not in the snapshot.
- [ ] **Step 2: Run `pnpm test`.** Expected: FAIL, modules missing.
- [ ] **Step 3: Implement.** Views are never stored, so a rule change applies to saved data.
- [ ] **Step 4: Run `pnpm check`.** Expected: PASS. Commit `T1-04: Stored settings and loading`.

### Task 5: The page and server

**Files:** Create `src/page.ts`, `src/styles.ts`, `src/server.ts`, `src/main.ts`, `README.md`, `CLAUDE.md`, `playwright.config.ts`, `e2e/fake-app.ts`, `e2e/tracker.spec.ts`. Test: `src/page.test.ts`, `src/server.test.ts`.

**Interfaces:** Consumes everything above. Produces:

```ts
function renderPage(state: TrackerState, options: { now: Date; search: string }): string;
function createApp(deps: { tracker: Tracker; port: number; now: () => Date }): Hono;
```

- [ ] **Step 1: Write failing page tests:**
  - Cards follow the spec's layout: name linked to GitHub, private label, current milestone, bar, count (done plus in review, over total), Last, Next, PRs.
  - The bar has `role="img"` and a label such as `3 done, 2 in review, 21 total`, with a separate lighter segment for in review.
  - PR title `<script>alert(1)</script>` appears escaped.
  - Seven PRs show five, then `and 2 more` linking to the repo's pull requests. Labels `Draft` and `Checks failing`.
  - An expanded card (`<details>`) has all milestones and tasks with their states, overall progress and recent commits.
  - Quiet repos are one line. A repo with an error says `Couldn't load` and the reason; the rest still appear.
  - `Find a repo` searches `other` and `hidden`, with Pin and Unhide buttons.
  - Problem messages: `no-gh` "Install the GitHub CLI, then run gh auth login."; `signed-out` "Run gh auth login in a terminal, then refresh."; `offline` "Can't reach GitHub."; `rate-limited` "GitHub's request limit is used up. Try again later."; `failed` "GitHub returned an error." With saved data, also `Showing data from {relative date and time}.`
  - No active repos: `No repos pushed in the last 30 days. Pin one below.`
- [ ] **Step 2: Write failing server tests** with Hono's `app.request`: `GET /` gives 200; `POST /refresh` and `POST /repos/:owner/:name/:action` redirect with 303; an unknown action is 404; a `Host` other than `127.0.0.1:{port}` or `localhost:{port}` is 403, which stops other websites reading the page; a POST whose `Origin` isn't this app is 403; the page's CSP is `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`.
- [ ] **Step 3: Run `pnpm test`.** Expected: FAIL, modules missing.
- [ ] **Step 4: Implement**, using Hono's `html` helper for escaping. Light and dark follow the system. `main.ts` prints the URL, and a port in use gives a one-line message and exit code 1.
- [ ] **Step 5: Write and run the browser test** against `e2e/fake-app.ts` (made-up repos): expand a card, pin a repo from search and see it first, hide it and bring it back, refresh. Check no horizontal scrolling at 390 px. Run `pnpm e2e`. Expected: PASS.
- [ ] **Step 6: Check it on real data.** Run `pnpm start`, compare three repos with GitHub, and look at light and dark screenshots.
- [ ] **Step 7: Run `pnpm check`.** Expected: PASS. Commit `T1-05: Page and server`.

### Task 6: agent-bisect plan

**Files:** Modify `docs/plan.md` in `conrad/agent-bisect`, in a separate worktree.

- [ ] **Step 1:** Under each step's milestone heading, add one unindented checkbox line above the numbered steps, using the existing step numbers as IDs: `- [ ] S: Feasibility spike`, `- [ ] 0: Project scaffold`. Leave every other line as it is. All are unticked: step S still needs Matt's review of its recommendation.
- [ ] **Step 2:** Run `parsePlan` on the result. Expected: no warnings, one task per step.
- [ ] **Step 3:** Commit on branch `plan-checklist`. Ask Matt before pushing and opening the PR.

### Task 7: flow-lens plan

**Files:** Modify `scripts/tasks.mjs`, `scripts/tasks.test.mjs`, `docs/plan/README.md`, `.claude/skills/next-task/SKILL.md` in `conrad/flow-lens`. Create (generated) `docs/plan.md`.

flow-lens has a tall stack of open PRs and uncommitted work in its main folder. Use a separate worktree, never that folder, and ask Matt when to base this: on the top of the stack, or on main once it has merged.

**Interfaces:** Produces `renderPlan(tasks, milestoneNames): string` and `pnpm tasks --write`.

- [ ] **Step 1: Write failing tests:** `built` becomes `[x]`; dependencies become `(needs M1-01)`; `blocked` becomes `(blocked: see details)`; each task links to its file; milestone names come from the table in `docs/plan/README.md`; the file starts with a comment saying it's generated; `--check` fails when `docs/plan.md` is out of date.
- [ ] **Step 2:** Run the tests. Expected: FAIL, `renderPlan` missing.
- [ ] **Step 3:** Implement, generate the file, and add `pnpm tasks --write` to the next-task skill where it sets a status.
- [ ] **Step 4:** Run `pnpm check` there, and `parsePlan` on the result. Expected: PASS, 21 tasks, no warnings.
- [ ] **Step 5:** Commit on branch `plan-file`. Ask Matt before pushing and opening the PR.
