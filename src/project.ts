import type { Commit, PlanFile, PullRequest, RepoDetail, RepoSummary } from "./model.ts";
import { parsePlan, type Plan, type PlanTask } from "./plan.ts";

export type TaskState = "done" | "in-review" | "blocked" | "waiting" | "ready";
export type TaskView = {
  id: string | null;
  title: string;
  state: TaskState;
  /** The PR that finishes a task in review. */
  pr: { number: number; url: string } | null;
  /** Why a blocked task is blocked. */
  reason: string | null;
  waitingOn: string[];
  doneAt: string | null;
  detailsUrl: string | null;
};
export type Progress = { done: number; inReview: number; total: number };
export type MilestoneView = { title: string; tasks: TaskView[]; progress: Progress };
export type ProjectView = {
  repo: RepoSummary;
  milestones: MilestoneView[];
  current: MilestoneView | null;
  overall: Progress | null;
  last: { text: string; date: string; url: string | null } | null;
  next: { task: TaskView } | { none: string } | null;
  prs: PullRequest[];
  prCount: number;
  commits: Commit[];
  notices: string[];
};

type Branch = { name: string; file: PlanFile; plan: Plan; pr: PullRequest | null };
type Ticked = { pr: PullRequest; date: string | null };
type FoundTask = { task: PlanTask; branch: Branch };

const keyOf = (task: PlanTask) => task.id ?? `title:${task.title}`;
const tasksOf = (plan: Plan) => plan.milestones.flatMap((milestone) => milestone.tasks);
const dateOf = (branch: Branch, task: PlanTask) => branch.file.lineDates[task.line - 1] ?? null;

/** How many PRs must merge before this one reaches the default branch. */
function stackDepth(pr: PullRequest, byHead: Map<string, PullRequest>): number {
  const seen = new Set<PullRequest>();
  for (let at: PullRequest | undefined = pr; at && !seen.has(at); at = byHead.get(at.base)) seen.add(at);
  return seen.size;
}

/** Branches of open PRs that have a plan, lowest in their stack first. A fork's PR can't change progress. */
function planBranches(prs: PullRequest[]): Branch[] {
  const own = prs.filter((pr) => !pr.fromFork);
  const byHead = new Map(own.map((pr) => [pr.head, pr]));
  return own
    .map((pr) => ({ pr, depth: stackDepth(pr, byHead) }))
    .sort((a, b) => a.depth - b.depth || a.pr.number - b.pr.number)
    .flatMap(({ pr }) =>
      pr.plan ? [{ name: pr.head, file: pr.plan, plan: parsePlan(pr.plan.text), pr }] : [],
    );
}

/** The default branch's plan, plus tasks that so far exist only on a PR's branch. */
function mergePlans(branches: Branch[]): { title: string; tasks: FoundTask[] }[] {
  const milestones: { title: string; tasks: FoundTask[] }[] = [];
  const known = new Set<string>();
  for (const branch of branches) {
    for (const { title, tasks } of branch.plan.milestones) {
      const added = tasks.filter((task) => !known.has(keyOf(task))).map((task) => ({ task, branch }));
      if (added.length === 0) continue;
      const existing = milestones.find((milestone) => milestone.title === title);
      if (existing) existing.tasks.push(...added);
      else milestones.push({ title, tasks: added });
    }
    for (const task of tasksOf(branch.plan)) known.add(keyOf(task));
  }
  return milestones;
}

function detailsUrl(repo: RepoSummary, branch: string, path: string | null): string | null {
  if (path === null) return null;
  const encodedBranch = branch.split("/").map(encodeURIComponent).join("/");
  const url = URL.parse(path, `${repo.url}/blob/${encodedBranch}/docs/`);
  return url?.protocol === "https:" ? url.href : null;
}

const countProgress = (tasks: TaskView[]): Progress => ({
  done: tasks.filter((task) => task.state === "done").length,
  inReview: tasks.filter((task) => task.state === "in-review").length,
  total: tasks.length,
});
const notStarted = ({ done, inReview, total }: Progress) => total - done - inReview;

function viewMilestones(repo: RepoSummary, main: Branch | null, prBranches: Branch[]): MilestoneView[] {
  const doneKeys = new Set((main ? tasksOf(main.plan) : []).filter((task) => task.done).map(keyOf));
  const inReview = new Map<string, Ticked>();
  for (const branch of prBranches) {
    for (const task of tasksOf(branch.plan)) {
      const key = keyOf(task);
      if (!task.done || doneKeys.has(key) || inReview.has(key)) continue;
      inReview.set(key, { pr: branch.pr!, date: dateOf(branch, task) });
    }
  }

  return mergePlans(main ? [main, ...prBranches] : prBranches).map(({ title, tasks }) => {
    const views = tasks.map(({ task, branch }): TaskView => {
      const review = inReview.get(keyOf(task));
      const waitingOn = task.needs.filter((id) => !doneKeys.has(id) && !inReview.has(id));
      const base = {
        id: task.id,
        title: task.title,
        pr: null,
        reason: null,
        waitingOn: [],
        doneAt: null,
        detailsUrl: detailsUrl(repo, branch.name, task.detailsPath),
      };
      if (branch === main && task.done) return { ...base, state: "done", doneAt: dateOf(branch, task) };
      if (review) {
        const { number, url } = review.pr;
        return { ...base, state: "in-review", pr: { number, url }, doneAt: review.date };
      }
      if (task.blocked !== null) return { ...base, state: "blocked", reason: task.blocked };
      if (waitingOn.length > 0) return { ...base, state: "waiting", waitingOn };
      return { ...base, state: "ready" };
    });
    return { title, tasks: views, progress: countProgress(views) };
  });
}

function findLast(tasks: TaskView[], detail: RepoDetail): ProjectView["last"] {
  let last: ProjectView["last"] = null;
  const consider = (text: string, date: string, url: string | null) => {
    if (!last || Date.parse(date) >= Date.parse(last.date)) last = { text, date, url };
  };
  for (const task of tasks) {
    if (task.doneAt)
      consider([task.id, task.title].filter(Boolean).join(" "), task.doneAt, task.pr?.url ?? null);
  }
  if (last) return last;
  const heads = detail.prs.flatMap((pr) => (pr.headCommit && !pr.fromFork ? [pr.headCommit] : []));
  for (const commit of [...heads, ...detail.commits.toReversed()])
    consider(commit.headline, commit.date, commit.url);
  return last;
}

function findNext(tasks: TaskView[]): ProjectView["next"] {
  if (tasks.length === 0) return null;
  const ready = tasks.find((task) => task.state === "ready");
  if (ready) return { task: ready };
  const { done, inReview, total } = countProgress(tasks);
  if (done === total) return { none: "All tasks are done" };
  if (done + inReview === total) return { none: "Remaining tasks are in review" };
  return { none: "Remaining tasks are blocked or waiting" };
}

function findNotices(repo: RepoSummary, detail: RepoDetail, main: Branch | null, hasPlan: boolean): string[] {
  if (repo.defaultBranch === null) return ["No commits yet"];
  if (detail.planProblem) return [detail.planProblem];
  if (main) return main.plan.warnings.map(({ line, message }) => `docs/plan.md line ${line}: ${message}`);
  return hasPlan ? [] : ["No docs/plan.md"];
}

export function buildProject(repo: RepoSummary, detail: RepoDetail): ProjectView {
  const main: Branch | null =
    detail.plan && repo.defaultBranch !== null
      ? { name: repo.defaultBranch, file: detail.plan, plan: parsePlan(detail.plan.text), pr: null }
      : null;
  // Without a readable main plan, a PR's copy would show finished work as still in review.
  const prBranches = detail.planProblem ? [] : planBranches(detail.prs);
  const milestones = viewMilestones(repo, main, prBranches);
  const tasks = milestones.flatMap((milestone) => milestone.tasks);

  return {
    repo,
    milestones,
    current:
      milestones.find(({ progress }) => notStarted(progress) > 0) ??
      milestones.findLast(({ progress }) => progress.done < progress.total) ??
      milestones.at(-1) ??
      null,
    overall: tasks.length > 0 ? countProgress(tasks) : null,
    last: findLast(tasks, detail),
    next: findNext(tasks),
    prs: detail.prs,
    prCount: detail.prCount,
    commits: detail.commits,
    notices: findNotices(repo, detail, main, prBranches.length > 0),
  };
}
