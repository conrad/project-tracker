import { createHash } from "node:crypto";

type FakePr = {
  number: number;
  title: string;
  branch: string;
  base?: string;
  plan?: string;
  draft?: boolean;
  checks?: string;
};
export type FakeRepo = {
  name: string;
  daysAgo: number;
  private?: boolean;
  plan?: string;
  commits?: string[];
  prs?: FakePr[];
  broken?: boolean;
};
export type FakeAccount = { id: number; login: string; repos: FakeRepo[]; installed?: boolean };

const id = (text: string) => createHash("sha1").update(text).digest("hex");

/**
 * Answers the requests the app sends GitHub, for made-up accounts. Sign in as `ann` with the code
 * `code-ann`. `requests` lists what was asked, and `down` makes every request fail.
 */
export function createFakeGitHub(accounts: FakeAccount[], now: () => number) {
  const github = {
    requests: [] as string[],
    down: false,
    revoked: new Set<string>(),
    fetch: answer as typeof fetch,
  };
  const date = (daysAgo: number) => new Date(now() - daysAgo * 86_400_000).toISOString();

  const commit = (
    login: string,
    repo: FakeRepo,
    branch: string,
    plan: string | undefined,
    headline: string,
  ) => ({
    oid: id(`${login}/${repo.name}/${branch}`),
    messageHeadline: headline,
    committedDate: date(repo.daysAgo),
    url: `https://github.com/${login}/${repo.name}/commit/${id(headline)}`,
    file: plan === undefined ? null : { object: { oid: id(plan) } },
  });

  function graphql(login: string, body: { query: string; variables: Record<string, string> }) {
    const owner = accounts.find((account) => account.login === login);
    const repo = owner?.repos.find(
      ({ name }) => body.variables["owner"] === login && name === body.variables["name"],
    );
    if (!repo)
      return Response.json({
        data: { repository: null },
        errors: [{ type: "NOT_FOUND", path: ["repository"] }],
      });
    if (repo.broken) return new Response("", { status: 502 });
    const prs = repo.prs ?? [];
    if (!body.query.includes("blame")) {
      const headlines = repo.commits ?? ["First commit"];
      return Response.json({
        data: {
          repository: {
            defaultBranchRef: {
              name: "main",
              target: {
                ...commit(login, repo, "main", repo.plan, headlines[0]!),
                history: {
                  nodes: headlines.map((headline) => commit(login, repo, "main", repo.plan, headline)),
                },
              },
            },
            pullRequests: {
              totalCount: prs.length,
              nodes: prs.map((pr) => ({
                number: pr.number,
                title: pr.title,
                url: `https://github.com/${login}/${repo.name}/pull/${pr.number}`,
                isDraft: pr.draft ?? false,
                isCrossRepository: false,
                baseRefName: pr.base ?? "main",
                headRefName: pr.branch,
                headRef: {
                  target: {
                    ...commit(login, repo, pr.branch, pr.plan, pr.title),
                    statusCheckRollup: pr.checks ? { state: pr.checks } : null,
                  },
                },
              })),
            },
          },
        },
      });
    }
    const plans = new Map([["main", repo.plan], ...prs.map((pr) => [pr.branch, pr.plan] as const)]);
    const byCommit = new Map(
      [...plans].map(([branch, plan]) => [id(`${login}/${repo.name}/${branch}`), plan]),
    );
    const found = Object.entries(body.variables).flatMap(([name, oid]) => {
      if (!/^c\d+$/.test(name)) return [];
      const text = byCommit.get(oid)!;
      const ranges = [
        {
          startingLine: 1,
          endingLine: text.split("\n").length,
          commit: { committedDate: date(repo.daysAgo) },
        },
      ];
      const object = { text, isTruncated: false, isBinary: false };
      return [[name.replace("c", "p"), { file: { object }, blame: { ranges } }] as const];
    });
    return Response.json({ data: { repository: Object.fromEntries(found) } });
  }

  async function answer(input: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : {};
    github.requests.push(`${method} ${url.pathname}`);
    if (github.down) throw new TypeError("fetch failed");

    if (url.pathname === "/login/oauth/access_token") {
      const login = /^code-(\w+)$/.exec(body.code ?? "")?.[1];
      if (!login) return Response.json({ error: "bad_verification_code" });
      return Response.json({
        access_token: `ghu_${login}`,
        expires_in: 28_800,
        refresh_token: `ghr_${login}`,
        refresh_token_expires_in: 15_897_600,
      });
    }
    if (url.pathname.startsWith("/applications/")) return new Response(null, { status: 204 });

    const login = /^Bearer ghu_(\w+)$/.exec(new Headers(init.headers).get("authorization") ?? "")?.[1];
    const account = accounts.find((candidate) => candidate.login === login);
    if (!account || github.revoked.has(account.login)) return new Response("", { status: 401 });
    if (url.pathname === "/user") return Response.json({ id: account.id, login: account.login });
    if (url.pathname === "/user/installations") {
      const installations =
        account.installed === false ? [] : [{ id: account.id, account: { id: account.id } }];
      return Response.json({ total_count: installations.length, installations });
    }
    if (url.pathname === `/user/installations/${account.id}/repositories`) {
      const repositories = account.repos.map((repo) => ({
        name: repo.name,
        full_name: `${account.login}/${repo.name}`,
        html_url: `https://github.com/${account.login}/${repo.name}`,
        pushed_at: date(repo.daysAgo),
        private: repo.private ?? false,
        fork: false,
        archived: false,
        owner: { id: account.id },
      }));
      return Response.json({ total_count: repositories.length, repositories });
    }
    if (url.pathname === "/graphql") return graphql(account.login, body);
    return new Response("", { status: 404 });
  }

  return github;
}
