# Project tracker: design

**Status:** Approved by Matt, 2026-12-19, then changed the same day from a private local page to a site anyone can
sign in to. Items marked *(my call)* are Claude's choices.

## Intent

Anyone can sign in with GitHub in a browser and see progress on all their own active projects in one place: what
was done last and when, what's next, how far along the plan is, and which PRs are open.

Progress can't come from GitHub issues or milestones, because the active repos don't use them. It comes
from a plan file kept in each repo.

**Goals**
- Open one page and know the state of every active project.
- One plan convention that people and agents can write and the app can always read.

**Non-goals**
- Editing plans, ticking tasks or merging PRs from the app. It only reads.
- Organization repos, forks, or sharing a dashboard with someone else.
- Showing unpushed local work. The app sees only what's on GitHub.

**It has failed if** it shows progress that isn't true, or shows one person another person's data. Missing or
unreadable data is shown as such, never guessed.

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

**Which repos.** Repos the signed-in person owns and has shared with the app, excluding forks and archived ones.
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

A task found only in an open PR's plan is shown and counted as part of the plan. Only lines the PR itself changed
count, judged by the commit that last changed each line. Otherwise an old branch would bring back tasks that the
default branch has since removed or reopened.

When two tasks share an ID, a PR's tick counts for neither, and the card warns about the ID.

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
- Unclosed code blocks and comments, and a milestone whose only checkboxes are indented: a warning naming the line.
- Plans over 64 KB aren't read, and lines over 2,000 characters are skipped, each with a notice. At most 100 repos
  are shown. This stops one person's files from slowing the site for everyone.
- One repo failing to load doesn't affect the others.
- GitHub unreachable: the last loaded data with its time if it's still in memory, otherwise a plain message.
- GitHub access expired or removed: back to the sign-in page, with the reason.
- No `docs/plan.md`: the notice links to short instructions for adding one.

## Signing in

- Signed out, every page is the sign-in page, the plan instructions or the privacy page.
- "Sign in with GitHub" uses a GitHub App's browser flow. Anyone can sign up, from day one.
- The app has read-only access to code, pull requests, issues, checks and commit statuses, only for the repos a person
  chooses. After a first sign-in with no repos shared, the page has a "Choose repos" button. The header always
  links to the same GitHub page to change the choice.
- A person sees only what their own GitHub token returns, filtered to repos they own.
- Sign out ends that session and revokes its GitHub token.
- "Delete my data" removes the person's account, pins and sessions, and ends the app's sign-in with GitHub. The next
  page says whether GitHub confirmed that, and how to uninstall the app, which only the person can do.

## Approaches

**App**
- **Hosted site with a GitHub App (picked):** browser sign-in, read-only, people choose repos. One extra setup step
  for each person, and Matt runs a server.
- **Hosted site with a classic GitHub OAuth app:** no repo-choosing step, but private repos need write access.
- **Everyone runs a local copy:** most private, but needs a terminal.

**Plan convention**
- **One checklist file (picked):** one quick read per branch, renders on GitHub, easy for agents to maintain.
- **A file per task:** room for detail, but heavy for small projects and slower to read.
- **GitHub issues:** built-in tracking, but plans would live away from the code.

## How it's built *(my calls)*

- TypeScript on Node with pnpm: a small server (Hono) that renders the page, with no browser code.
- Runs on Matt's Mac first. Hosting is chosen with Matt before it goes public.
- Sign-in uses `state` and PKCE. GitHub tokens last 8 hours and are renewed with a single-use refresh token.
- SQLite (built into Node) stores people, pins, hidden repos, and sessions with encrypted GitHub tokens. Session
  IDs are stored only as hashes. Sessions last 30 days.
- Repo data is held in memory per person for five minutes and never saved. A Refresh button reloads it.
- The app sends GitHub only read requests, apart from renewing and revoking its own tokens.
- Text from repos is escaped, and only `https` links are made clickable.

Separate parts: the plan parser, the rules above as pure functions, the GitHub reader, and the page. The
parser and rules are tested from sample plans, including stacked PRs and malformed files. The GitHub reader is
tested against saved responses, and the page with a browser test. Sign-in is tested against a fake GitHub, including
two people signed in at once.

## Getting existing repos onto the convention

Separate changes in each repo, as PRs for Matt to review:
- **flow-lens:** its `pnpm tasks` script generates `docs/plan.md` from the task files, and `pnpm tasks --check`
  fails if it's out of date. The task files stay the source.
- **agent-bisect:** its existing `docs/plan.md` gets a checkbox line for each step. The "Done when" criteria stay.
- **Other repos:** get a plan the next time work happens in them, through the global Claude instructions.

## Left to the builder

Visual styling within the layout above (light and dark), exact wording, query batching and file layout.

## Agent factory runs (added 2026-12-20)

The agent factory (`~/Code/agent-factory`) keeps a GitHub issue per run in the target repo, labelled
`factory`, plus `factory: waiting on you` at a gate or `factory: stuck` when it stopped. The tracker reads
open `factory` issues and lists those two kinds at the top of the page and on the project's card. A repo
whose issues it can't read still loads. Factory PRs tick their task in `docs/plan.md`, so they already show
as "in review". Design on the factory's side: `docs/tracker-link.md` in agent-factory.
