/** Data read from GitHub. Dates are ISO strings. */

export type Commit = { headline: string; date: string; url: string };

export type PlanFile = {
  text: string;
  /** When each line last changed: `lineDates[line - 1]`. */
  lineDates: (string | null)[];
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
  nameWithOwner: string;
  name: string;
  url: string;
  pushedAt: string | null;
  isPrivate: boolean;
};

export type RepoDetail = {
  /** Null when the repo has no commits. */
  defaultBranch: string | null;
  commits: Commit[];
  plan: PlanFile | null;
  planProblem: string | null;
  prs: PullRequest[];
  /** All open PRs, which can be more than `prs` holds. */
  prCount: number;
};
