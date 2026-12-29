import { GitHubError, gitHubRequest, readJson } from "./errors.ts";
import type { Commit, FactoryRun, PlanFile, PullRequest, RepoDetail, RepoSummary } from "./model.ts";

export type GitHub = {
  /** Repos the person owns and has shared with the app. `installed` is false until they've chosen some. */
  listRepos(userId: number): Promise<{ repos: RepoSummary[]; installed: boolean }>;
  readRepo(repo: RepoSummary): Promise<RepoDetail>;
};

const API = "https://api.github.com";
const PAGE_SIZE = 100;
const PLAN_PATH = "docs/plan.md";
const PLANS_PER_QUERY = 10;
/** Far larger than a real plan. Plans are read for every open PR, so big ones add up. */
const MAX_PLAN_BYTES = 64 * 1024;

type RestRepo = {
  id: number;
  name: string;
  full_name: string;
  html_url: string;
  pushed_at: string | null;
  private: boolean;
  fork: boolean;
  archived: boolean;
  owner: { id: number };
};
type Installation = { id: number; account: { id: number } | null };

type CommitNode = {
  oid: string;
  messageHeadline: string;
  committedDate: string;
  url: string;
  file?: { object?: { oid?: string; byteSize?: number } | null } | null;
  statusCheckRollup?: { state: string } | null;
};
type PullRequestNode = {
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  isCrossRepository: boolean;
  baseRefName: string;
  headRefName: string;
  headRef: { target: CommitNode | null } | null;
};
type Overview = {
  defaultBranchRef: {
    name: string;
    target: CommitNode & { history: { nodes: CommitNode[] }; planHistory?: { nodes: { oid: string }[] } };
  } | null;
  pullRequests: { totalCount: number; nodes: PullRequestNode[] };
  issues?: { nodes: IssueNode[] } | null;
};
type IssueNode = { title: string; url: string; labels: { nodes: { name: string }[] } | null };
type PlanCommit = {
  file: { object: { text: string | null; isTruncated: boolean; isBinary: boolean | null } | null } | null;
  blame: {
    ranges: { startingLine: number; endingLine: number; commit: { oid: string; committedDate: string } }[];
  };
};
type GraphQLError = { type?: string; path?: (string | number)[] };

/** The agent factory keeps an issue per run, labelled by what the run needs from the person. */
const FACTORY_LABEL = "factory";
const FACTORY_NEEDS: Record<string, FactoryRun["need"]> = {
  "factory: waiting on you": "waiting",
  "factory: stuck": "stuck",
};
const COMMIT_FIELDS = "oid messageHeadline committedDate url";
const PLAN_ID = `file(path: "${PLAN_PATH}") { object { ... on Blob { oid byteSize } } }`;
const OVERVIEW_QUERY = `query ($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef {
      name
      target { ... on Commit { ${COMMIT_FIELDS} ${PLAN_ID} history(first: 10) { nodes { ${COMMIT_FIELDS} } } planHistory: history(first: 100, path: "${PLAN_PATH}") { nodes { oid } } } }
    }
    pullRequests(states: OPEN, first: 50, orderBy: { field: CREATED_AT, direction: DESC }) {
      totalCount
      nodes {
        number title url isDraft isCrossRepository baseRefName headRefName
        headRef { target { ... on Commit { ${COMMIT_FIELDS} ${PLAN_ID} statusCheckRollup { state } } } }
      }
    }
    issues(states: OPEN, labels: ["${FACTORY_LABEL}"], first: 20, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { title url labels(first: 10) { nodes { name } } }
    }
  }
}`;

function planQuery(count: number): string {
  const indexes = Array.from({ length: count }, (_, index) => index);
  return `query ($owner: String!, $name: String!, ${indexes.map((i) => `$c${i}: GitObjectID!`).join(", ")}) {
  repository(owner: $owner, name: $name) {
    ${indexes.map((i) => `p${i}: object(oid: $c${i}) { ...plan }`).join("\n    ")}
  }
}
fragment plan on Commit {
  file(path: "${PLAN_PATH}") { object { ... on Blob { text isTruncated isBinary } } }
  blame(path: "${PLAN_PATH}") { ranges { startingLine endingLine commit { oid committedDate } } }
}`;
}

const CHECKS: Record<string, PullRequest["checks"]> = {
  SUCCESS: "passing",
  FAILURE: "failing",
  ERROR: "failing",
  PENDING: "pending",
  EXPECTED: "pending",
};

/**
 * GitHub sends an error for each branch with no plan. Check results and factory runs are extra, so
 * the rest still counts without them.
 */
function isExpected({ type, path }: GraphQLError): boolean {
  const field = path?.at(-1);
  const extra = path?.includes("statusCheckRollup") || path?.[1] === "issues";
  return (type === "NOT_FOUND" && field === "file") || (extra ?? false);
}

function toFactoryRuns(issues: Overview["issues"]): FactoryRun[] {
  return (issues?.nodes ?? []).flatMap(({ title, url, labels }) => {
    const need = labels?.nodes.map(({ name }) => FACTORY_NEEDS[name]).find(Boolean);
    return need ? [{ title: title.replace(/^Factory run: /, ""), url, need }] : [];
  });
}

const toCommit = (node: CommitNode): Commit => ({
  headline: node.messageHeadline,
  date: node.committedDate,
  url: node.url,
});

function toPlanFile(commit: PlanCommit | null | undefined): PlanFile | null {
  const blob = commit?.file?.object;
  if (!blob || blob.isTruncated || blob.isBinary || blob.text === null) return null;
  const lines: PlanFile["lines"] = [];
  for (const { startingLine, endingLine, commit: changed } of commit.blame.ranges) {
    for (let line = startingLine; line <= endingLine; line++) {
      lines[line - 1] = { date: changed.committedDate, commit: changed.oid };
    }
  }
  return { text: blob.text, lines };
}

export function createGitHub({ fetch: send, token }: { fetch: typeof fetch; token: string }): GitHub {
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "User-Agent": "project-tracker",
  };

  async function listAll<T>(path: string, field: string): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; ; page++) {
      const url = `${API}${path}?per_page=${PAGE_SIZE}&page=${page}`;
      const body = (await readJson(await gitHubRequest(send, url, { headers }))) as Record<string, T[]>;
      const batch = body[field];
      if (!Array.isArray(batch)) throw new GitHubError("failed", `GitHub's answer for ${path} had no list`);
      items.push(...batch);
      if (batch.length < PAGE_SIZE) return items;
    }
  }

  async function query<T>(repo: RepoSummary, text: string, commits: Record<string, string> = {}): Promise<T> {
    const [owner, name] = repo.nameWithOwner.split("/");
    const response = await gitHubRequest(send, `${API}/graphql`, {
      method: "POST",
      headers,
      body: JSON.stringify({ query: text, variables: { owner, name, ...commits } }),
    });
    const body = (await readJson(response)) as {
      data?: { repository: T | null } | null;
      errors?: GraphQLError[];
    };
    const unexpected = (body.errors ?? []).filter((error) => !isExpected(error));
    if (unexpected.some((error) => error.type === "RATE_LIMITED")) {
      throw new GitHubError("rate-limited", "GitHub's GraphQL limit is used up");
    }
    if (unexpected.length > 0 || !body.data?.repository) {
      const types = unexpected.map((error) => error.type ?? "unknown").join(", ");
      throw new GitHubError("failed", `GitHub couldn't answer the query (${types || "no data"})`);
    }
    return body.data.repository;
  }

  /** Reads plans by blob ID. `commits` gives a commit that has each one. */
  async function readPlans(
    repo: RepoSummary,
    commits: Map<string, string>,
  ): Promise<Map<string, PlanFile | null>> {
    const plans = new Map<string, PlanFile | null>();
    const wanted = [...commits];
    for (let start = 0; start < wanted.length; start += PLANS_PER_QUERY) {
      const group = wanted.slice(start, start + PLANS_PER_QUERY);
      const variables = Object.fromEntries(group.map(([, commit], index) => [`c${index}`, commit]));
      const found = await query<Record<string, PlanCommit | null>>(repo, planQuery(group.length), variables);
      group.forEach(([blob], index) => plans.set(blob, toPlanFile(found[`p${index}`])));
    }
    return plans;
  }

  return {
    async listRepos(userId) {
      const installations = await listAll<Installation>("/user/installations", "installations");
      const own = installations.filter((installation) => installation.account?.id === userId);
      const lists = await Promise.all(
        own.map(({ id }) => listAll<RestRepo>(`/user/installations/${id}/repositories`, "repositories")),
      );
      const repos = lists.flat().filter((repo) => repo.owner.id === userId && !repo.fork && !repo.archived);
      return {
        installed: own.length > 0,
        repos: repos.map((repo) => ({
          id: repo.id,
          nameWithOwner: repo.full_name,
          name: repo.name,
          url: repo.html_url,
          pushedAt: repo.pushed_at,
          isPrivate: repo.private,
        })),
      };
    },

    async readRepo(repo) {
      const { defaultBranchRef: main, pullRequests, issues } = await query<Overview>(repo, OVERVIEW_QUERY);
      const commits = new Map<string, string>();
      const planId = (node: CommitNode | null | undefined) => {
        const { oid: blob, byteSize = 0 } = node?.file?.object ?? {};
        if (node && blob && byteSize <= MAX_PLAN_BYTES && !commits.has(blob)) commits.set(blob, node.oid);
        return blob ?? null;
      };
      const mainPlan = planId(main?.target);
      const prPlans = pullRequests.nodes.map((pr) =>
        pr.isCrossRepository ? null : planId(pr.headRef?.target),
      );
      const plans = await readPlans(repo, commits);
      const planOf = (blob: string | null) => (blob === null ? null : (plans.get(blob) ?? null));

      return {
        defaultBranch: main?.name ?? null,
        commits: main?.target.history.nodes.map(toCommit) ?? [],
        plan: planOf(mainPlan),
        planProblem:
          mainPlan !== null && !planOf(mainPlan) ? `${PLAN_PATH} is over 64 KB or isn't text` : null,
        planHistory: main?.target.planHistory?.nodes.map(({ oid }) => oid) ?? [],
        prCount: pullRequests.totalCount,
        factoryRuns: toFactoryRuns(issues),
        prs: pullRequests.nodes.map((pr, index): PullRequest => {
          const head = pr.headRef?.target ?? null;
          return {
            number: pr.number,
            title: pr.title,
            url: pr.url,
            isDraft: pr.isDraft,
            checks: CHECKS[head?.statusCheckRollup?.state ?? ""] ?? null,
            base: pr.baseRefName,
            head: pr.headRefName,
            fromFork: pr.isCrossRepository,
            headCommit: head && toCommit(head),
            plan: planOf(prPlans[index] ?? null),
          };
        }),
      };
    },
  };
}
