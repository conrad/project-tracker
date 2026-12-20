import { html, raw } from "hono/html";
import { relativeDate } from "./dates.ts";
import type { GitHubProblem } from "./errors.ts";
import type { FactoryRun, PullRequest, RepoSummary } from "./model.ts";
import {
  buildProject,
  type MilestoneView,
  type Progress,
  type ProjectView,
  type TaskView,
} from "./project.ts";
import { selectRepos } from "./select.ts";
import { STYLES } from "./styles.ts";
import type { Action, RepoResult, TrackerState } from "./tracker.ts";

export type Html = ReturnType<typeof html>;

const PRS_SHOWN = 5;

const PROBLEMS: Record<GitHubProblem, string> = {
  offline: "Can't reach GitHub.",
  "rate-limited": "GitHub's request limit is used up. Try again later.",
  failed: "GitHub returned an error.",
  "signed-out": "Sign in again.",
};

const EXAMPLE_PLAN = `# Plan

## M1: First version
- [x] M1-01: Set up the project
- [ ] M1-02: Sign-in page ([details](specs/sign-in.md))
- [ ] M1-03: Dashboard (needs M1-02)

## M2: Launch
- [ ] M2-01: Choose hosting (blocked: waiting on pricing)`;

const layout = (title: string, body: Html): Html =>
  html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title}</title>
        <style>
          ${raw(STYLES)}
        </style>
      </head>
      <body>
        <div class="wrap">${body}</div>
      </body>
    </html>`;

/** Links only to https addresses, and shows anything else as text. */
const link = (url: string | null, text: string): Html =>
  url && URL.parse(url)?.protocol === "https:" ? html`<a href="${url}">${text}</a>` : html`${text}`;

const when = (iso: string, now: Date): Html => html`<time datetime="${iso}">${relativeDate(iso, now)}</time>`;

const button = (path: string, label: string, className = ""): Html =>
  html`<form method="post" action="${path}"><button class="${className}">${label}</button></form>`;

const markButton = (repo: RepoSummary, action: Action, label: string): Html =>
  html`<form method="post" action="/repos/${repo.id}/${action}">
    <button class="small" aria-label="${label} ${repo.name}">${label}</button>
  </form>`;

const taskName = (task: TaskView): Html => html`${task.id} ${link(task.detailsUrl, task.title)}`;

function progressBar({ done, inReview, total }: Progress): Html {
  const width = (count: number) => `width:${(count / total) * 100}%`;
  const label = `${done} done, ${inReview} in review, ${total} total`;
  return html`<div class="bar" role="img" aria-label="${label}" title="${label}">
      ${done > 0 && html`<span class="done" style="${width(done)}"></span>`}
      ${inReview > 0 && html`<span class="review" style="${width(inReview)}"></span>`}
    </div>
    <span class="count">${done + inReview}/${total}</span>
    ${inReview > 0 && html`<span class="muted">${inReview} in review</span>`}`;
}

const progressRow = (title: string, progress: Progress): Html =>
  html`<div class="progress"><span>${title}</span>${progressBar(progress)}</div>`;

function taskState(task: TaskView): Html {
  switch (task.state) {
    case "done":
      return html`Done`;
    case "in-review":
      return html`In review ${task.pr && link(task.pr.url, `#${task.pr.number}`)}`;
    case "blocked":
      return html`Blocked: ${task.reason}`;
    case "waiting":
      return html`Waiting on ${task.waitingOn.join(", ")}`;
    case "ready":
      return html`Ready`;
  }
}

const milestone = ({ title, tasks }: MilestoneView): Html =>
  html`<h3>${title}</h3>
    <ul class="tasks">
      ${tasks.map((task) => html`<li><span>${taskName(task)}</span> <span class="state">${taskState(task)}</span></li>`)}
    </ul>`;

const pullRequest = (pr: PullRequest): Html =>
  html`<li>
    ${link(pr.url, `#${pr.number} ${pr.title}`)} ${pr.isDraft && html`<span class="tag">Draft</span>`}
    ${pr.checks === "failing" && html`<span class="tag bad">Checks failing</span>`}
  </li>`;

function openPrs({ repo, prs, prCount }: ProjectView): Html {
  const shown = prs.slice(0, PRS_SHOWN);
  const rest = prCount - shown.length;
  return html`<dt>PRs</dt>
    <dd>
      <ul>
        ${shown.map(pullRequest)}
        ${rest > 0 && html`<li>${link(`${repo.url}/pulls`, `and ${rest} more`)}</li>`}
      </ul>
    </dd>`;
}

const NEEDS: Record<FactoryRun["need"], string> = { waiting: "Waiting on you", stuck: "Stuck" };

const factoryRun = (run: FactoryRun): Html =>
  html`${link(run.url, run.title)}
    <span class="tag ${run.need === "stuck" ? "bad" : ""}">${NEEDS[run.need]}</span>`;

const notice = (text: string): Html =>
  html`<p class="notice">
    ${text} ${text === "No docs/plan.md" && html`· <a href="/plan-format">How to add one</a>`}
  </p>`;

function cardBody(view: ProjectView, runs: FactoryRun[], now: Date): Html {
  const { current, overall, last, next, commits } = view;
  return html`${current && progressRow(current.title, current.progress)}
    <dl>
      ${
        last &&
        html`<dt>Last</dt>
          <dd>${link(last.url, last.text)}, ${when(last.date, now)}</dd>`
      }
      ${
        next &&
        html`<dt>Next</dt>
          <dd>${"task" in next ? taskName(next.task) : next.none}</dd>`
      }
      ${view.prCount > 0 && openPrs(view)}
      ${
        runs.length > 0 &&
        html`<dt>Runs</dt>
          <dd>
            <ul>
              ${runs.map((run) => html`<li>${factoryRun(run)}</li>`)}
            </ul>
          </dd>`
      }
    </dl>
    ${view.notices.map(notice)}
    ${
      (overall || commits.length > 0) &&
      html`<details>
        <summary>${overall ? "Plan and commits" : "Commits"}</summary>
        ${overall && progressRow("Whole plan", overall)} ${view.milestones.map(milestone)}
        ${
          commits.length > 0 &&
          html`<h3>Recent commits</h3>
            <ul class="tasks">
              ${commits.map(
                (commit) =>
                  html`<li>
                    <span>${link(commit.url, commit.headline)}</span>
                    <span class="state">${when(commit.date, now)}</span>
                  </li>`,
              )}
            </ul>`
        }
      </details>`
    }`;
}

const loadError = (result: RepoResult | undefined) =>
  `Couldn't load: ${result && "error" in result ? result.error : "refresh to try again"}`;

const repoName = (repo: RepoSummary): Html =>
  html`${link(repo.url, repo.name)} ${repo.isPrivate && html`<span class="tag">Private</span>`}`;

const card = (repo: RepoSummary, result: RepoResult | undefined, isPinned: boolean, now: Date): Html =>
  html`<article class="card">
    <header>
      <h2>${link(repo.url, repo.name)}</h2>
      ${repo.isPrivate && html`<span class="tag">Private</span>`}
      <div class="actions">
        ${isPinned ? markButton(repo, "unpin", "Unpin") : markButton(repo, "pin", "Pin")}
        ${markButton(repo, "hide", "Hide")}
      </div>
    </header>
    ${
      result && "detail" in result
        ? cardBody(buildProject(repo, result.detail), result.detail.factoryRuns, now)
        : html`<p class="notice">${loadError(result)}</p>`
    }
  </article>`;

function quietRow(repo: RepoSummary, result: RepoResult | undefined, now: Date): Html {
  const view = result && "detail" in result ? buildProject(repo, result.detail) : null;
  const summary = !view
    ? loadError(result)
    : view.overall
      ? `${view.overall.done + view.overall.inReview}/${view.overall.total} tasks`
      : view.notices[0];
  const prs = view?.prCount ?? 0;
  return html`<li>
    ${repoName(repo)} <span class="muted">${summary}</span>
    ${prs > 0 && link(`${repo.url}/pulls`, `${prs} open PR${prs === 1 ? "" : "s"}`)}
    ${repo.pushedAt && html`<span class="muted">${when(repo.pushedAt, now)}</span>`}
    <div class="actions">${markButton(repo, "pin", "Pin")} ${markButton(repo, "hide", "Hide")}</div>
  </li>`;
}

function findRepo(other: RepoSummary[], hidden: RepoSummary[], search: string, now: Date): Html {
  const matches = (repo: RepoSummary) => repo.name.toLowerCase().includes(search.trim().toLowerCase());
  const row = (repo: RepoSummary, action: Action, label: string) =>
    html`<li>
      ${repoName(repo)}
      <span class="muted"
        >${action === "unhide" ? "Hidden · " : ""}${repo.pushedAt ? when(repo.pushedAt, now) : "never pushed"}</span
      >
      <div class="actions">${markButton(repo, action, label)}</div>
    </li>`;
  const rows = [
    ...hidden.filter(matches).map((repo) => row(repo, "unhide", "Unhide")),
    ...other.filter(matches).map((repo) => row(repo, "pin", "Pin")),
  ];
  return html`<h2 class="section" id="find">Find a repo</h2>
    <form class="search" method="get" action="/#find" role="search">
      <input
        type="search"
        name="q"
        value="${search}"
        aria-label="Search older and hidden repos"
        placeholder="Older and hidden repos"
      />
      <button>Search</button>
    </form>
    ${
      rows.length === 0
        ? html`<p class="muted">No older or hidden repos match.</p>`
        : html`<details ${search ? "open" : ""}>
            <summary>${rows.length} older or hidden</summary>
            <ul class="rows">
              ${rows}
            </ul>
          </details>`
    }`;
}

function repoSections(
  { snapshot, settings }: TrackerState,
  installUrl: string,
  now: Date,
  search: string,
): Html {
  if (!snapshot) return html``;
  if (!snapshot.installed) {
    return html`<div class="card">
      <h2>Choose which repos to track</h2>
      <p>GitHub will ask which of your repos this app may read. You can change that at any time.</p>
      <a class="button primary" href="${installUrl}">Choose repos</a>
    </div>`;
  }
  const { active, quiet, other, hidden } = selectRepos(snapshot.repos, settings, now);
  const resultOf = (repo: RepoSummary) => snapshot.details.get(repo.nameWithOwner);
  return html`${active.map((repo) => card(repo, resultOf(repo), settings.pinned.includes(repo.id), now))}
  ${active.length === 0 && html`<p class="card">No repos pushed in the last 30 days. Pin one below.</p>`}
  ${
    quiet.length > 0 &&
    html`<h2 class="section">Quiet</h2>
      <ul class="rows">
        ${quiet.map((repo) => quietRow(repo, resultOf(repo), now))}
      </ul>`
  }
  ${other.length + hidden.length > 0 && findRepo(other, hidden, search, now)}`;
}

/** Agent factory runs, in every repo the person hasn't hidden, that need them. */
function factorySection({ snapshot, settings }: TrackerState): Html {
  const rows = (snapshot?.repos ?? [])
    .filter((repo) => !settings.hidden.includes(repo.id))
    .flatMap((repo) => {
      const result = snapshot?.details.get(repo.nameWithOwner);
      const runs = result && "detail" in result ? result.detail.factoryRuns : [];
      return runs.map((run) => html`<li>${link(repo.url, repo.name)} · ${factoryRun(run)}</li>`);
    });
  if (rows.length === 0) return html``;
  return html`<section class="card" aria-labelledby="factory-runs">
    <h2 id="factory-runs">Factory runs that need you</h2>
    <ul class="rows">
      ${rows}
    </ul>
  </section>`;
}

function problemBanner({ problem, snapshot }: TrackerState, now: Date): Html {
  if (!problem) return html``;
  const minutes = snapshot ? Math.floor((now.getTime() - snapshot.loadedAt) / 60_000) : 0;
  const age = minutes < 1 ? "just now" : `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  return html`<p class="banner" role="status">
    ${PROBLEMS[problem]} ${snapshot && `Showing data from ${age}.`}
  </p>`;
}

export function dashboardPage(options: {
  login: string;
  state: TrackerState;
  installUrl: string;
  now: Date;
  search: string;
}): Html {
  const { login, state, installUrl, now, search } = options;
  return layout(
    "Project tracker",
    html`<div class="top">
        <h1>Project tracker</h1>
        <span class="muted">${login}</span>
        <a href="${installUrl}">Choose repos</a>
        ${button("/refresh", "Refresh")} ${button("/sign-out", "Sign out")}
      </div>
      <main>
        ${problemBanner(state, now)} ${factorySection(state)} ${repoSections(state, installUrl, now, search)}
      </main>
      <footer>
        <a href="/plan-format">Plan format</a>
        <a href="/privacy">Privacy</a>
        <details>
          <summary>Delete my data</summary>
          <p>
            This removes your pins, hidden repos and sign-ins here, and ends this app's sign-in with GitHub.
            The next page shows how to uninstall it from your GitHub account too.
          </p>
          ${button("/delete-account", "Delete my data", "danger")}
        </details>
      </footer>`,
  );
}

export const signInPage = (message: string | null): Html =>
  layout(
    "Project tracker",
    html`<main class="prose">
        <h1>Project tracker</h1>
        ${message && html`<p class="banner" role="status">${message}</p>`}
        <p>
          See how all your GitHub projects are going: what was done last, what's next, and which PRs are open.
        </p>
        ${button("/sign-in", "Sign in with GitHub", "primary")}
        <p class="muted">Read-only. You choose which repos it can see.</p>
      </main>
      <footer><a href="/plan-format">Plan format</a> <a href="/privacy">Privacy</a></footer>`,
  );

const infoPage = (title: string, body: Html): Html =>
  layout(
    `${title} · Project tracker`,
    html`<main class="prose">
      <p><a href="/">Project tracker</a></p>
      <h1>${title}</h1>
      ${body}
    </main>`,
  );

export const planHelpPage = (): Html =>
  infoPage(
    "Plan format",
    html`<p>Add a file called <code>docs/plan.md</code> to a repo and its progress appears here.</p>
      <pre>${EXAMPLE_PLAN}</pre>
      <ul>
        <li>Each <code>##</code> heading is a milestone. Each checkbox under it, not indented, is a task.</li>
        <li>Start each task with an ID that's unique in the file and never reused.</li>
        <li>List tasks in the order you'll do them. The first one that's ready is shown as next.</li>
        <li>
          <code>(needs ID, ID)</code> and <code>(blocked: reason)</code> are optional, at the end of the line.
        </li>
        <li>
          Tick the box in the same commit or PR that finishes the task. Until the PR is merged, it shows as in
          review.
        </li>
        <li>Put longer notes in other files and link to them from the task.</li>
      </ul>`,
  );

export const accountDeletedPage = (signInEnded: boolean): Html =>
  infoPage(
    "Your data is deleted",
    html`<p>Your pins, hidden repos and sign-ins are gone from this site.</p>
      ${
        !signInEnded &&
        html`<p class="banner" role="status">
          This site couldn't reach GitHub to end this app's sign-in. You can end it under
          <a href="https://github.com/settings/apps/authorizations">Authorized GitHub Apps</a>.
        </p>`
      }
      <p>
        The app is still installed on your GitHub account. To remove it, uninstall it under
        <a href="https://github.com/settings/installations">Installed GitHub Apps</a>.
      </p>`,
  );

export const privacyPage = (): Html =>
  infoPage(
    "Privacy",
    html`<h2>What this site reads</h2>
      <p>
        With your permission, it reads your GitHub username, and the plans, commits, pull requests, check
        results and agent factory issues of the repos you choose. It can't change anything in them.
      </p>
      <h2>What it keeps</h2>
      <ul>
        <li>Your GitHub account number and username, and which repos you've pinned or hidden.</li>
        <li>Your sign-in for up to 30 days, with an encrypted GitHub access token.</li>
        <li>What it reads from your repos stays in memory for about five minutes and is never saved.</li>
      </ul>
      <h2>Cookies</h2>
      <p>Only the ones that keep you signed in. There's no tracking, and nothing is shared with anyone.</p>
      <h2>Removing it</h2>
      <p>
        "Delete my data", at the bottom of your dashboard, removes everything above and ends this app's
        sign-in with GitHub. To uninstall the app as well, use
        <a href="https://github.com/settings/installations">your GitHub settings</a>.
      </p>`,
  );
