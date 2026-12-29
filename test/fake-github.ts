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
  id?: number;
  name: string;
  daysAgo: number;
  private?: boolean;
  plan?: string;
  commits?: string[];
  prs?: FakePr[];
  broken?: boolean;
  /** Agent factory runs, as the open issues the factory keeps for them. */
  factoryRuns?: { number: number; title: string; label: string }[];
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
  /** Refresh tokens work once, as GitHub's do. */
  const refreshTokens = new Set<string>();
  const accessTokens = new Map<string, number>();
  let issued = 0;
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
    file: plan === undefined ? null : { object: { oid: id(plan), byteSize: plan.length } },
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
                planHistory: { nodes: [{ oid: id(`${login}/${repo.name}/main`) }] },
              },
            },
            issues: {
              nodes: (repo.factoryRuns ?? []).map((run) => ({
                title: `Factory run: ${run.title}`,
                url: `https://github.com/${login}/${repo.name}/issues/${run.number}`,
                labels: { nodes: [{ name: "factory" }, { name: run.label }] },
              })),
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
          commit: { oid, committedDate: date(repo.daysAgo) },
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
      if (body.client_secret !== "secret") return Response.json({ error: "incorrect_client_credentials" });
      const isRenewal = body.grant_type === "refresh_token";
      if (isRenewal && !refreshTokens.delete(body.refresh_token))
        return Response.json({ error: "bad_refresh_token" });
      const login = (
        isRenewal ? /^ghr_([a-z]+)_/.exec(body.refresh_token) : /^code-([a-z]+)$/.exec(body.code ?? "")
      )?.[1];
      if (!login || (!isRenewal && !body.code_verifier))
        return Response.json({ error: "bad_verification_code" });
      const refreshToken = `ghr_${login}_${++issued}`;
      refreshTokens.add(refreshToken);
      accessTokens.set(`ghu_${login}_${issued}`, now() + 28_800_000);
      return Response.json({
        access_token: `ghu_${login}_${issued}`,
        expires_in: 28_800,
        refresh_token: refreshToken,
        refresh_token_expires_in: 15_897_600,
      });
    }
    if (url.pathname.startsWith("/applications/")) return new Response(null, { status: 204 });

    const token = new Headers(init.headers).get("authorization")?.replace("Bearer ", "") ?? "";
    const login = (accessTokens.get(token) ?? 0) > now() ? token.split("_")[1] : undefined;
    const account = accounts.find((candidate) => candidate.login === login);
    if (!account || github.revoked.has(account.login)) return new Response("", { status: 401 });
    if (url.pathname === "/user") return Response.json({ id: account.id, login: account.login });
    if (url.pathname === "/user/installations") {
      const installations =
        account.installed === false ? [] : [{ id: account.id, account: { id: account.id } }];
      return Response.json({ total_count: installations.length, installations });
    }
    if (url.pathname === `/user/installations/${account.id}/repositories`) {
      const repositories = account.repos.map((repo, index) => ({
        id: repo.id ?? account.id * 100 + index,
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
