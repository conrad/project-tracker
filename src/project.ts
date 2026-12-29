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

type FoundTask = { task: PlanTask; milestone: string; date: string | null };
type Branch = { name: string; pr: PullRequest | null; plan: Plan; tasks: FoundTask[] };

/** Tasks with no ID are told apart by their milestone and title. */
const keyOf = ({ task, milestone }: FoundTask) => task.id ?? JSON.stringify([milestone, task.title]);

function readBranch(name: string, file: PlanFile, pr: PullRequest | null, inherited: Set<string>): Branch {
  const plan = parsePlan(file.text);
  const tasks = plan.milestones.flatMap(({ title, tasks: own }) =>
    own.flatMap((task): FoundTask[] => {
      const change = file.lines[task.line - 1];
      if (change && inherited.has(change.commit)) return [];
      return [{ task, milestone: title, date: change?.date ?? null }];
    }),
  );
  return { name, pr, plan, tasks };
}

/** Keys that more than one task on the branch has, so a tick can't be matched to either. */
function sharedKeys({ tasks }: Branch): Set<string> {
  const seen = new Set<string>();
  return new Set(tasks.map(keyOf).filter((key) => seen.size === seen.add(key).size));
}

/** How many PRs must merge before this one reaches the default branch. */
function stackDepth(pr: PullRequest, byHead: Map<string, PullRequest>): number {
  const seen = new Set<PullRequest>();
  for (let at: PullRequest | undefined = pr; at && !seen.has(at); at = byHead.get(at.base)) seen.add(at);
  return seen.size;
}

/**
 * What open PRs add or tick, lowest in their stack first. Lines that came from the default branch are
 * left out: an old PR still has tasks that were since removed or reopened. A fork's PR can't change progress.
 */
function planBranches({ prs, planHistory }: RepoDetail): Branch[] {
  const own = prs.filter((pr) => !pr.fromFork);
  const byHead = new Map(own.map((pr) => [pr.head, pr]));
  const inherited = new Set(planHistory);
  return own
    .map((pr) => ({ pr, depth: stackDepth(pr, byHead) }))
    .sort((a, b) => a.depth - b.depth || a.pr.number - b.pr.number)
    .flatMap(({ pr }) => (pr.plan ? [readBranch(pr.head, pr.plan, pr, inherited)] : []));
}

/** The default branch's plan, plus tasks that so far exist only on a PR's branch. */
function mergePlans(branches: Branch[]): { title: string; tasks: { found: FoundTask; branch: Branch }[] }[] {
  const milestones = new Map<string, { found: FoundTask; branch: Branch }[]>();
  const known = new Set<string>();
  for (const branch of branches) {
    for (const found of branch.tasks) {
      if (known.has(keyOf(found))) continue;
      const tasks = milestones.get(found.milestone) ?? [];
      tasks.push({ found, branch });
      milestones.set(found.milestone, tasks);
    }
    for (const found of branch.tasks) known.add(keyOf(found));
  }
  return [...milestones].map(([title, tasks]) => ({ title, tasks }));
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
  const mainTasks = main?.tasks ?? [];
  const open = new Set(mainTasks.filter(({ task }) => !task.done).map(keyOf));
  const done = new Set(mainTasks.map(keyOf).filter((key) => !open.has(key)));
  const unclear = new Set([main, ...prBranches].flatMap((branch) => (branch ? [...sharedKeys(branch)] : [])));
  const inReview = new Map<string, { pr: PullRequest; date: string | null }>();
  for (const { pr, tasks } of prBranches) {
    for (const found of tasks) {
      const key = keyOf(found);
      if (!found.task.done || done.has(key) || unclear.has(key) || inReview.has(key)) continue;
      inReview.set(key, { pr: pr!, date: found.date });
    }
  }

  return mergePlans(main ? [main, ...prBranches] : prBranches).map(({ title, tasks }) => {
    const views = tasks.map(({ found, branch }): TaskView => {
      const { task, date } = found;
      const base = {
        id: task.id,
        title: task.title,
        pr: null,
        reason: null,
        waitingOn: [],
        doneAt: null,
        detailsUrl: detailsUrl(repo, branch.name, task.detailsPath),
      };
      if (!branch.pr && task.done) return { ...base, state: "done", doneAt: date };
      const review = branch.pr && task.done ? { pr: branch.pr, date } : undefined;
      const ticked = inReview.get(keyOf(found)) ?? review;
      if (ticked) {
        const { number, url } = ticked.pr;
        return { ...base, state: "in-review", pr: { number, url }, doneAt: ticked.date };
      }
      if (task.blocked !== null) return { ...base, state: "blocked", reason: task.blocked };
      const waitingOn = task.needs.filter((id) => !done.has(id) && !inReview.has(id));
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

function findNotices(
  detail: RepoDetail,
  main: Branch | null,
  prBranches: Branch[],
  hasTasks: boolean,
): string[] {
  if (detail.defaultBranch === null) return ["No commits yet"];
  if (detail.planProblem) return [detail.planProblem];
  if (main) return main.plan.warnings.map(({ line, message }) => `docs/plan.md line ${line}: ${message}`);
  const branch = prBranches.find(({ plan, tasks }) => tasks.length > 0 || plan.milestones.length === 0);
  if (!branch && !hasTasks) return ["No docs/plan.md"];
  return (branch?.plan.warnings ?? []).map(
    ({ line, message }) => `docs/plan.md in #${branch!.pr!.number}, line ${line}: ${message}`,
  );
}

export function buildProject(repo: RepoSummary, detail: RepoDetail): ProjectView {
  const main =
    detail.plan && detail.defaultBranch !== null
      ? readBranch(detail.defaultBranch, detail.plan, null, new Set())
      : null;
  // Without a readable main plan, a PR's copy would show finished work as still in review.
  const prBranches = detail.planProblem ? [] : planBranches(detail);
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
    notices: findNotices(detail, main, prBranches, tasks.length > 0),
  };
}
