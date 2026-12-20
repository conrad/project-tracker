import { expect, test } from "vitest";
import { GitHubError } from "./errors.ts";
import { createGitHub } from "./github.ts";
import type { RepoSummary } from "./model.ts";

const ME = 7;
const REPO: RepoSummary = {
  id: 11,
  nameWithOwner: "ann/app",
  name: "app",
  url: "https://github.com/ann/app",
  pushedAt: "2026-12-10T00:00:00Z",
  isPrivate: true,
};
type GraphQLBody = { query: string; variables: Record<string, string> };

/** A client whose requests are answered by `answer`, and a list of what it asked for. */
function client(answer: (url: URL, body: GraphQLBody) => Response | Promise<Response>) {
  const requests: { url: URL; headers: Headers; body: GraphQLBody }[] = [];
  const github = createGitHub({
    token: "ghu_secret",
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const body = (init?.body ? JSON.parse(String(init.body)) : {}) as GraphQLBody;
      requests.push({ url, headers: new Headers(init?.headers), body });
      return answer(url, body);
    },
  });
  return { github, requests };
}

const restRepo = (name: string, more: object = {}) => ({
  id: 11,
  name,
  full_name: `ann/${name}`,
  html_url: `https://github.com/ann/${name}`,
  pushed_at: "2026-12-10T00:00:00Z",
  private: false,
  fork: false,
  archived: false,
  owner: { id: ME },
  ...more,
});
const installation = (id: number, account: number) => ({ id, account: { id: account } });

test("lists the person's own repos from their own installation, across pages", async () => {
  const all = [
    restRepo("fork", { fork: true }),
    restRepo("old", { archived: true }),
    restRepo("someone-elses", { owner: { id: 8 } }),
    restRepo("secret", { private: true, pushed_at: null }),
    ...Array.from({ length: 146 }, (_, index) => restRepo(`r${index}`)),
  ];
  const { github, requests } = client((url) => {
    if (url.pathname === "/user/installations") {
      return Response.json({ total_count: 2, installations: [installation(1, 99), installation(2, ME)] });
    }
    const page = Number(url.searchParams.get("page"));
    return Response.json({ total_count: 150, repositories: all.slice((page - 1) * 100, page * 100) });
  });
  const { repos, installed } = await github.listRepos(ME);
  expect(installed).toBe(true);
  expect(repos).toHaveLength(147);
  expect(repos[0]).toEqual({
    id: 11,
    nameWithOwner: "ann/secret",
    name: "secret",
    url: "https://github.com/ann/secret",
    pushedAt: null,
    isPrivate: true,
  });
  expect(requests.map(({ url }) => url.pathname + url.search)).toEqual([
    "/user/installations?per_page=100&page=1",
    "/user/installations/2/repositories?per_page=100&page=1",
    "/user/installations/2/repositories?per_page=100&page=2",
  ]);
  expect(requests[0]?.headers.get("authorization")).toBe("Bearer ghu_secret");
});

test("says when the app isn't installed on the person's own account", async () => {
  const { github } = client(() => Response.json({ total_count: 1, installations: [installation(1, 99)] }));
  expect(await github.listRepos(ME)).toEqual({ repos: [], installed: false });
});

const commitNode = (headline: string, oid = "c".repeat(40), more: object = {}) => ({
  oid,
  messageHeadline: headline,
  committedDate: "2026-12-01T00:00:00Z",
  url: `https://github.com/ann/app/commit/${headline}`,
  ...more,
});
const planBlob = (oid: string, byteSize = 100) => ({ file: { object: { oid, byteSize } } });
const prNode = (number: number, target: object | null, more: object = {}) => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/ann/app/pull/${number}`,
  isDraft: false,
  isCrossRepository: false,
  baseRefName: "main",
  headRefName: `branch-${number}`,
  headRef: target && { target },
  ...more,
});
const overview = (main: object | null, prs: object[] = [], totalCount = prs.length) => ({
  repository: {
    defaultBranchRef: main && {
      name: "main",
      target: {
        ...commitNode("main"),
        history: { nodes: [commitNode("newest"), commitNode("older")] },
        planHistory: { nodes: [{ oid: "p2" }, { oid: "p1" }] },
        ...main,
      },
    },
    pullRequests: { totalCount, nodes: prs },
  },
});
const planCommit = (text: string | null, ranges: [number, number, string][], more: object = {}) => ({
  file: { object: { text, isTruncated: false, isBinary: false, ...more } },
  blame: {
    ranges: ranges.map(([startingLine, endingLine, committedDate]) => ({
      startingLine,
      endingLine,
      commit: { oid: `at ${committedDate}`, committedDate },
    })),
  },
});
const isPlanQuery = (body: GraphQLBody) => body.query.includes("blame");

test("reads commits, PRs and the plan with a date for each line", async () => {
  const { github, requests } = client((_, body) =>
    Response.json({
      data: isPlanQuery(body)
        ? {
            repository: {
              p0: planCommit("a\nb\nc\n", [
                [1, 2, "2026-12-02T00:00:00Z"],
                [3, 3, "2026-12-03T00:00:00Z"],
              ]),
            },
          }
        : overview(planBlob("1"), [prNode(5, commitNode("head"), { isDraft: true })], 60),
    }),
  );
  const detail = await github.readRepo(REPO);
  expect(detail).toMatchObject({
    defaultBranch: "main",
    commits: [{ headline: "newest", date: "2026-12-01T00:00:00Z" }, { headline: "older" }],
    plan: {
      text: "a\nb\nc\n",
      lines: [
        { date: "2026-12-02T00:00:00Z", commit: "at 2026-12-02T00:00:00Z" },
        { date: "2026-12-02T00:00:00Z", commit: "at 2026-12-02T00:00:00Z" },
        { date: "2026-12-03T00:00:00Z", commit: "at 2026-12-03T00:00:00Z" },
      ],
    },
    planHistory: ["p2", "p1"],
    planProblem: null,
    prCount: 60,
    prs: [
      {
        number: 5,
        title: "PR 5",
        isDraft: true,
        base: "main",
        head: "branch-5",
        fromFork: false,
        headCommit: { headline: "head" },
        plan: null,
      },
    ],
  });
  expect(requests[0]?.body.variables).toEqual({ owner: "ann", name: "app" });
  expect(requests.every(({ body }) => !/mutation/i.test(body.query))).toBe(true);
});

test("a repo without a plan isn't an error, though GitHub sends one with the data", async () => {
  const { github, requests } = client(() =>
    Response.json({
      data: overview({ file: null }, [prNode(1, commitNode("head", "d".repeat(40), { file: null }))]),
      errors: [
        {
          type: "NOT_FOUND",
          path: ["repository", "defaultBranchRef", "target", "file"],
          message: "Could not resolve file",
        },
        {
          type: "NOT_FOUND",
          path: ["repository", "pullRequests", "nodes", 0, "headRef", "target", "file"],
          message: "x",
        },
      ],
    }),
  );
  expect(await github.readRepo(REPO)).toMatchObject({ plan: null, planProblem: null, prs: [{ number: 1 }] });
  expect(requests).toHaveLength(1);
});

test("a problem reading only check results leaves them out", async () => {
  const { github } = client(() =>
    Response.json({
      data: overview({}, [prNode(1, commitNode("head", undefined, { statusCheckRollup: null }))]),
      errors: [
        {
          type: "FORBIDDEN",
          path: ["repository", "pullRequests", "nodes", 0, "headRef", "target", "statusCheckRollup"],
        },
      ],
    }),
  );
  expect((await github.readRepo(REPO)).prs[0]?.checks).toBeNull();
});

test("a repo with no commits has no default branch", async () => {
  const { github } = client(() => Response.json({ data: overview(null) }));
  expect(await github.readRepo(REPO)).toEqual({
    defaultBranch: null,
    commits: [],
    plan: null,
    planProblem: null,
    planHistory: [],
    prs: [],
    prCount: 0,
    factoryRuns: [],
  });
});

test.each([
  ["SUCCESS", "passing"],
  ["FAILURE", "failing"],
  ["ERROR", "failing"],
  ["PENDING", "pending"],
  ["EXPECTED", "pending"],
])("check state %s is %s", async (state, checks) => {
  const { github } = client(() =>
    Response.json({
      data: overview({}, [prNode(1, commitNode("h", undefined, { statusCheckRollup: { state } }))]),
    }),
  );
  expect((await github.readRepo(REPO)).prs[0]?.checks).toBe(checks);
});

test.each([{ isTruncated: true }, { isBinary: true, text: null }])(
  "says when the plan can't be read: %j",
  async (more) => {
    const { github } = client((_, body) =>
      Response.json({
        data: isPlanQuery(body) ? { repository: { p0: planCommit("a", [], more) } } : overview(planBlob("1")),
      }),
    );
    expect(await github.readRepo(REPO)).toMatchObject({
      plan: null,
      planProblem: "docs/plan.md is over 64 KB or isn't text",
    });
  },
);

test("doesn't download plans over 64 KB", async () => {
  const prs = [prNode(1, commitNode("h", undefined, planBlob("big too", 65_537)))];
  const { github, requests } = client(() => Response.json({ data: overview(planBlob("big", 65_537), prs) }));
  expect(await github.readRepo(REPO)).toMatchObject({
    plan: null,
    planProblem: "docs/plan.md is over 64 KB or isn't text",
  });
  expect(requests).toHaveLength(1);
});

test("reads each different plan once, and never a fork's", async () => {
  const branch = (number: number, plan: string, more: object = {}) =>
    prNode(number, commitNode(`h${number}`, String(number).repeat(40), planBlob(plan)), more);
  const { github, requests } = client((_, body) =>
    Response.json({
      data: isPlanQuery(body)
        ? { repository: { p0: planCommit("main plan", []), p1: planCommit("branch plan", []) } }
        : overview(planBlob("one"), [
            branch(1, "one"),
            branch(2, "two"),
            branch(3, "two"),
            branch(4, "evil", { isCrossRepository: true }),
          ]),
    }),
  );
  const detail = await github.readRepo(REPO);
  expect(detail.plan?.text).toBe("main plan");
  expect(detail.prs.map((pr) => pr.plan?.text ?? null)).toEqual([
    "main plan",
    "branch plan",
    "branch plan",
    null,
  ]);
  expect(requests).toHaveLength(2);
  expect(requests[1]?.body.variables).toMatchObject({ c0: "c".repeat(40), c1: "2".repeat(40) });
  expect(requests[1]?.body.variables).not.toHaveProperty("c2");
});

test("reads many plans in groups of ten", async () => {
  const prs = Array.from({ length: 12 }, (_, index) =>
    prNode(index + 1, commitNode(`h${index}`, undefined, planBlob(`plan ${index}`))),
  );
  const { github, requests } = client((_, body) => {
    if (!isPlanQuery(body)) return Response.json({ data: overview({}, prs) });
    const aliases = [...body.query.matchAll(/(p\d+):/g)].map((match) => match[1]!);
    return Response.json({
      data: { repository: Object.fromEntries(aliases.map((alias) => [alias, planCommit("text", [])])) },
    });
  });
  expect((await github.readRepo(REPO)).prs.every((pr) => pr.plan?.text === "text")).toBe(true);
  expect(requests).toHaveLength(3);
});

const problemOf = async (response: () => Response | Promise<Response>) => {
  const error = await client(response)
    .github.readRepo(REPO)
    .catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(GitHubError);
  expect((error as Error).message).not.toContain("secret");
  return (error as GitHubError).problem;
};

test("turns failures into problems people can act on", async () => {
  expect(await problemOf(() => new Response("", { status: 401 }))).toBe("signed-out");
  expect(await problemOf(() => Promise.reject(new TypeError("fetch failed")))).toBe("offline");
  expect(await problemOf(() => Response.json({ errors: [{ type: "RATE_LIMITED", message: "x" }] }))).toBe(
    "rate-limited",
  );
  expect(
    await problemOf(() =>
      Response.json({ data: { repository: null }, errors: [{ type: "NOT_FOUND", path: ["repository"] }] }),
    ),
  ).toBe("failed");
  expect(
    await problemOf(() =>
      Response.json({
        data: overview({}),
        errors: [{ type: "INTERNAL", path: ["repository", "pullRequests"] }],
      }),
    ),
  ).toBe("failed");
  expect(await problemOf(() => Response.json({}))).toBe("failed");
});

const issue = (number: number, ...labels: string[]) => ({
  title: `Factory run: Run ${number}`,
  url: `https://github.com/ann/app/issues/${number}`,
  labels: { nodes: ["factory", ...labels].map((name) => ({ name })) },
});

test("reads factory runs that are waiting on the person, and only those", async () => {
  const issues = [issue(1, "factory: waiting on you"), issue(2, "factory: stuck"), issue(3)];
  const { github, requests } = client(() =>
    Response.json({ data: { repository: { ...overview(null).repository, issues: { nodes: issues } } } }),
  );
  expect((await github.readRepo(REPO)).factoryRuns).toEqual([
    { title: "Run 1", url: "https://github.com/ann/app/issues/1", need: "waiting" },
    { title: "Run 2", url: "https://github.com/ann/app/issues/2", need: "stuck" },
  ]);
  expect(requests[0]?.body.query).toContain('issues(states: OPEN, labels: ["factory"]');
});

test("a repo whose issues can't be read still loads", async () => {
  const { github } = client(() =>
    Response.json({
      data: { repository: { ...overview(null).repository, issues: null } },
      errors: [{ type: "FORBIDDEN", path: ["repository", "issues"] }],
    }),
  );
  expect(await github.readRepo(REPO)).toMatchObject({ factoryRuns: [], defaultBranch: null });
});
