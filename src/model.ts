/** Data read from GitHub. Dates are ISO strings. */

export type Commit = { headline: string; date: string; url: string };

/** When a line last changed, and in which commit (by its ID). */
export type LineChange = { date: string; commit: string };

export type PlanFile = {
  text: string;
  /** `lines[line - 1]` */
  lines: (LineChange | undefined)[];
};

export type PullRequest = {
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  checks: "passing" | "failing" | "pending" | null;
  base: string;
  head: string;
  fromFork: boolean;
  headCommit: Commit | null;
  plan: PlanFile | null;
};

export type RepoSummary = {
  /** GitHub's number for the repo, which stays the same when it's renamed. */
  id: number;
  nameWithOwner: string;
  name: string;
  url: string;
  pushedAt: string | null;
  isPrivate: boolean;
};

/** A run of the agent factory, from its GitHub issue, that needs the person. */
export type FactoryRun = { title: string; url: string; need: "waiting" | "stuck" };

export type RepoDetail = {
  /** Null when the repo has no commits. */
  defaultBranch: string | null;
  commits: Commit[];
  plan: PlanFile | null;
  planProblem: string | null;
  /** Commits on the default branch that changed the plan, newest first. */
  planHistory: string[];
  prs: PullRequest[];
  /** All open PRs, which can be more than `prs` holds. */
  prCount: number;
  factoryRuns: FactoryRun[];
};
