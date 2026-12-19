# Project tracker: design

**Status:** Approved by Matt, 2026-12-19. Items marked *(my call)* are Claude's choices, approved with the rest.

## Intent

Show progress on all of Matt's active GitHub projects in one place: what was done last and when, what's
next, how far along the plan is, and which PRs are open.

Progress can't come from GitHub issues or milestones, because the active repos don't use them. It comes
from a plan file kept in each repo.

**Goals**
- Open one page and know the state of every active project.
- One plan convention that people and agents can write and the app can always read.

**Non-goals**
- Editing plans, ticking tasks or merging PRs from the app. It only reads.
- Other people's projects, organization repos, or hosting it for anyone else.
- Showing unpushed local work. The app sees only what's on GitHub.

**It has failed if** it shows progress that isn't true. Missing or unreadable data is shown as such, never guessed.

## Plan convention

Every repo has `docs/plan.md`:

```markdown
# Plan

## M0: Foundation
- [x] M0-01: Docs, scaffold and CI

## M1: Local explorer
- [x] M1-01: Synthetic session fixtures
- [ ] M1-02: Path tree ([details](plan/m1/m1-02-path-tree.md))
- [ ] M1-03: Conversion view (needs M1-02)
- [ ] M1-04: Choose hosting (blocked: waiting on pricing)
```

- A `##` heading with at least one checkbox under it is a milestone. Other headings and prose are ignored.
- A top-level checkbox is a task: `- [ ] ID: Title`. IDs are unique in the file and never reused.
  Nested checkboxes are notes and don't count.
- Tasks are in build order.
- Optional, at the end of the line: `(needs ID, ID)` and `(blocked: reason)`.
- The box is ticked in the same commit or PR that finishes the task.
- Specs and detail live in other files, linked from the task.

## What you see

```
flow-lens           M1 Local explorer  ███░░░░░░░  3/21      private
  Last   M1-02 Path tree, today
  Next   M1-03 Path ranking
  PRs    #4 M1-02a: Review fixes · #3 M1-02: Path tree · #2 M1-01: Synthetic session fixtures

ai-server           No docs/plan.md                          private
  Last   Add a PR review server that runs the review-pr skill, 18 days ago

── Quiet ─────────────────────────────────────────────────────────────
hapi                No docs/plan.md      1 open PR           7 weeks ago
```

Illustrative: flow-lens needs a `docs/plan.md` before its bar can appear.

Clicking a project expands it: all milestones and tasks, overall progress, and recent commits.

## Rules

**Which repos.** Repos Matt owns, excluding forks and archived ones.
- Active: pushed in the last 30 days, or pinned. Pinned first, then most recently pushed.
- Quiet: pushed 30 to 90 days ago. Older repos are left out but can be found and pinned.
- Any repo can be hidden, and hidden repos can be brought back.

**Task state**, in this order:
1. Ticked on the default branch: **done**.
2. Ticked on the branch of an open PR: **in review**, linked to the PR. With stacked PRs, the link goes to
   the lowest PR in the stack that ticks it.
3. Marked `blocked`: **blocked**, with the reason.
4. Any `needs` task not done or in review: **waiting**.
5. Otherwise: **ready**.

A task found only in an open PR's plan is shown and counted as part of the plan.

**Progress bar.** Done tasks fill the bar; in-review tasks are a lighter segment *(my call)*. The count is
done plus in review, out of all tasks. The card shows the current milestone, which is the first with a task
not done or in review. If there is none, it shows the last milestone that isn't fully done. The expanded
view also shows overall progress.

**Last.** The most recently ticked task, dated by the commit that last changed its line (GitHub's blame
data), on the default branch or an open PR branch. Rewording a ticked task therefore changes its date, which
is acceptable. With no plan or nothing ticked, use the latest commit on the default branch or an open PR branch.

**Next.** The first ready task in the file. If none is ready, say why: everything is done, in review,
blocked or waiting.

**Open PRs.** Number, title and link for every open PR, plus draft and failing-check labels *(my call)*.
Cards show up to five, then "and N more".

**Problems are visible.**
- No plan file: "No docs/plan.md", with last activity and PRs still shown.
- A plan with no tasks, duplicate IDs, or a `needs` pointing to an unknown ID: a warning naming the line.
- One repo failing to load doesn't affect the others.
- GitHub unreachable or signed out: the last loaded data with its time, and how to fix it.

## Approaches

**App**
- **Local web page (picked):** readable bars and links, private repos stay private, uses the existing `gh`
  sign-in. Only works on this Mac while it's running.
- **Terminal command:** smaller, but links, expanding and scanning many projects are worse.
- **Hosted site:** works from a phone, but needs login, hosting and a stored token for private repos.

**Plan convention**
- **One checklist file (picked):** one quick read per branch, renders on GitHub, easy for agents to maintain.
- **A file per task:** room for detail, but heavy for small projects and slower to read.
- **GitHub issues:** built-in tracking, but plans would live away from the code.

## How it's built *(my calls)*

- TypeScript on Node with pnpm: a small local server (Hono) that renders the page, with little browser code.
- Started with `pnpm start`. It listens on `127.0.0.1` only.
- GitHub's GraphQL API, with the token from `gh auth token`. The token stays in the server: never written to
  disk, logged or sent to the page. The app sends GitHub only read queries.
- Loads on open and on a Refresh button. Results are cached for five minutes.
- Pins, hidden repos and the last loaded data are in `~/.local/share/project-tracker/`, outside the repo.
- Text from repos is escaped, and only `https` links are made clickable.
- No database.

Separate parts: the plan parser, the rules above as pure functions, the GitHub reader, and the page. The
parser and rules are tested from sample plans, including stacked PRs and malformed files. The GitHub reader is
tested against saved responses, and the page with a browser test.

## Getting existing repos onto the convention

Separate changes in each repo, as PRs for Matt to review:
- **flow-lens:** its `pnpm tasks` script generates `docs/plan.md` from the task files, and `pnpm tasks --check`
  fails if it's out of date. The task files stay the source.
- **agent-bisect:** its existing `docs/plan.md` gets a checkbox line for each step. The "Done when" criteria stay.
- **Other repos:** get a plan the next time work happens in them, through the global Claude instructions.

## Left to the builder

Visual styling within the layout above (light and dark), exact wording, query batching and file layout.
