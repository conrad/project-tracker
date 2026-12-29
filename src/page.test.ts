import { expect, test } from "vitest";
import type { PullRequest, RepoDetail, RepoSummary } from "./model.ts";
import { accountDeletedPage, dashboardPage, planHelpPage, privacyPage, signInPage } from "./page.ts";
import { parsePlan } from "./plan.ts";
import type { RepoResult, Snapshot, TrackerState } from "./tracker.ts";

const now = new Date("2026-12-19T12:00:00Z");
const INSTALL = "https://github.com/apps/tracker/installations/new";
const IDS = ["app", "onebox", "secretbox", "pyramid"];
const repo = (name: string, daysAgo = 1, more: Partial<RepoSummary> = {}): RepoSummary => ({
  id: IDS.indexOf(name) + 1,
  nameWithOwner: `ann/${name}`,
  name,
  url: `https://github.com/ann/${name}`,
  pushedAt: new Date(now.getTime() - daysAgo * 86_400_000).toISOString(),
  isPrivate: false,
  ...more,
});
const detail = (more: Partial<RepoDetail> = {}): { detail: RepoDetail } => ({
  detail: {
    defaultBranch: "main",
    commits: [],
    plan: null,
    planProblem: null,
    planHistory: [],
    prs: [],
    prCount: more.prs?.length ?? 0,
    factoryRuns: [],
    ...more,
  },
});
const planFile = (text: string) => ({
  text,
  lines: text.split("\n").map(() => ({ date: "2026-12-18T12:00:00Z", commit: "c" })),
});
const pr = (number: number, more: Partial<PullRequest> = {}): PullRequest => ({
  number,
  title: `Change ${number}`,
  url: `https://github.com/ann/app/pull/${number}`,
  isDraft: false,
  checks: null,
  base: "main",
  head: `b${number}`,
  fromFork: false,
  headCommit: null,
  plan: null,
  ...more,
});
const render = async (
  shown: [RepoSummary, RepoResult?][],
  state: Partial<TrackerState> & { snapshotMore?: Partial<Snapshot> } = {},
  search = "",
) => {
  const { snapshotMore, ...rest } = state;
  const snapshot: Snapshot = {
    loadedAt: now.getTime(),
    installed: true,
    repos: shown.map(([summary]) => summary),
    details: new Map(
      shown.flatMap(([summary, result]) => (result ? [[summary.nameWithOwner, result] as const] : [])),
    ),
    ...snapshotMore,
  };
  return String(
    await dashboardPage({
      login: "ann",
      state: { snapshot, settings: { pinned: [], hidden: [] }, problem: null, ...rest },
      installUrl: INSTALL,
      now,
      search,
    }),
  );
};
/** What a person reads: no tags, single spaces. */
const textOf = (page: string) =>
  page
    .replace(/<style>[\s\S]*?<\/style>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#39;", "'")
    .replace(/\s+/g, " ");

const PLAN =
  "## M1: Local explorer\n- [x] M1-01: Fixtures\n- [ ] M1-02: Path tree\n- [ ] M1-03: Ranking\n- [ ] M1-04: Hosting (blocked: pricing)\n## M2: Ship\n- [ ] M2-01: Deploy (needs M1-04)";
const withPlan = detail({
  plan: planFile(PLAN),
  prs: [pr(3, { title: "M1-02: Path tree", plan: planFile(PLAN.replace("[ ] M1-02", "[x] M1-02")) })],
  commits: [
    { headline: "Add fixtures", date: "2026-12-18T12:00:00Z", url: "https://github.com/ann/app/commit/1" },
  ],
});

test("a card shows the milestone, progress, what was last, what's next and open PRs", async () => {
  const page = await render([[repo("app", 1, { isPrivate: true }), withPlan]]);
  expect(page).toContain('href="https://github.com/ann/app"');
  expect(page).toContain('role="img" aria-label="1 done, 1 in review, 4 total"');
  const text = textOf(page);
  expect(text).toContain("Private");
  expect(text).toContain("M1: Local explorer");
  expect(text).toContain("2/4");
  expect(text).toMatch(/Last M1-02 Path tree , yesterday/);
  expect(text).toMatch(/Next M1-03 Ranking/);
  expect(page).toContain('href="https://github.com/ann/app/pull/3"');
});

test("the bar has a part for done and a part for in review", async () => {
  const page = await render([[repo("app"), withPlan]]);
  expect(page).toMatch(/class="done" style="width:25%"/);
  expect(page).toMatch(/class="review" style="width:25%"/);
});

test("an expanded card has every task with its state, overall progress and commits", async () => {
  const text = textOf(await render([[repo("app"), withPlan]]));
  expect(text).toContain("2/5");
  for (const part of [
    "M1-01 Fixtures Done",
    "M1-02 Path tree In review #3",
    "M1-03 Ranking Ready",
    "M1-04 Hosting Blocked: pricing",
    "M2-01 Deploy Waiting on M1-04",
    "Add fixtures",
  ]) {
    expect(text).toContain(part);
  }
});

test("text from GitHub can't become markup", async () => {
  const evil = "<script>alert(1)</script>";
  const page = await render([
    [
      repo("app"),
      detail({
        plan: planFile(`## ${evil}\n- [ ] A1: ${evil} (blocked: ${evil})`),
        prs: [pr(1, { title: evil })],
        commits: [{ headline: evil, date: "2026-12-18T12:00:00Z", url: "javascript:alert(1)" }],
      }),
    ],
  ]);
  expect(page).not.toContain("<script");
  expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(page).not.toContain("javascript:");
  expect(await render([], {}, `"><script>`)).not.toContain("<script");
});

test("shows five PRs, then links to the rest", async () => {
  const prs = Array.from({ length: 7 }, (_, index) => pr(index + 1));
  const page = await render([[repo("app"), detail({ prs, prCount: 60 })]]);
  expect(textOf(page)).toContain("and 55 more");
  expect(page).toContain('href="https://github.com/ann/app/pulls"');
  expect(page).toContain("Change 5");
  expect(page).not.toContain("Change 6");
});

test("labels drafts and failing checks", async () => {
  const text = textOf(
    await render([
      [
        repo("app"),
        detail({ prs: [pr(1, { isDraft: true, checks: "failing" }), pr(2, { checks: "passing" })] }),
      ],
    ]),
  );
  expect(text).toMatch(/Change 1 Draft Checks failing/);
  expect(text.match(/Checks failing/g)).toHaveLength(1);
});

test("a repo without a plan links to how to add one", async () => {
  const page = await render([[repo("app"), detail()]]);
  expect(page).toMatch(/No docs\/plan\.md[\s\S]*href="\/plan-format"/);
  expect(page).not.toContain('role="img"');
});

test("says why nothing is next", async () => {
  expect(textOf(await render([[repo("app"), detail({ plan: planFile("## A\n- [x] 1: X") })]]))).toContain(
    "Next All tasks are done",
  );
});

test("quiet repos take one line each", async () => {
  const text = textOf(
    await render([
      [repo("app"), detail()],
      [repo("hapi", 53), detail({ prs: [pr(1)] })],
    ]),
  );
  expect(text).toMatch(/Quiet hapi No docs\/plan\.md 1 open PR 7 weeks ago/);
});

test("one repo's error leaves the others alone", async () => {
  const text = textOf(
    await render([
      [repo("bad"), { error: "GitHub answered 502 for /graphql" }],
      [repo("app"), withPlan],
    ]),
  );
  expect(text).toContain("Couldn't load: GitHub answered 502 for /graphql");
  expect(text).toContain("M1: Local explorer");
});

test("older and hidden repos can be searched and brought back", async () => {
  const repos: [RepoSummary][] = [[repo("onebox", 900)], [repo("pyramid", 900)], [repo("secretbox", 1)]];
  const settings = { pinned: [], hidden: [3] };
  const page = await render(repos, { settings }, "BOX");
  expect(page).toContain('value="BOX"');
  expect(page).toContain('action="/repos/2/pin"');
  expect(page).toContain('action="/repos/3/unhide"');
  expect(page).not.toContain("pyramid");
  expect(textOf(await render(repos, { settings }, "zzz"))).toContain("No older or hidden repos match");
});

test("pinned repos can be unpinned", async () => {
  const page = await render([[repo("app"), detail()]], { settings: { pinned: [1], hidden: [] } });
  expect(page).toContain('action="/repos/1/unpin"');
  expect(page).toContain('action="/repos/1/hide"');
});

test.each([
  ["offline", "Can't reach GitHub."],
  ["rate-limited", "GitHub's request limit is used up. Try again later."],
  ["failed", "GitHub returned an error."],
] as const)("explains the problem %s", async (problem, message) => {
  const withData = textOf(
    await render([[repo("app"), detail()]], {
      problem,
      snapshotMore: { loadedAt: now.getTime() - 3 * 60_000 },
    }),
  );
  expect(withData).toContain(`${message} Showing data from 3 minutes ago.`);
  expect(withData).toContain("app");
  const without = textOf(await render([], { problem, snapshot: null }));
  expect(without).toContain(message);
  expect(without).not.toContain("Showing data");
  expect(without).not.toContain("No repos pushed");
});

test("asks people who haven't shared repos to choose some", async () => {
  const page = await render([], { snapshotMore: { installed: false } });
  expect(page).toContain(`href="${INSTALL}"`);
  expect(textOf(page)).toContain("Choose which repos to track");
});

test("says when no repo is active", async () => {
  expect(textOf(await render([[repo("old", 900)]]))).toContain(
    "No repos pushed in the last 30 days. Pin one below.",
  );
});

test("the plan instructions show an example the app itself can read", async () => {
  const page = String(await planHelpPage());
  const example = /<pre>([\s\S]*?)<\/pre>/.exec(page)![1]!;
  expect(parsePlan(example).warnings).toEqual([]);
  expect(parsePlan(example).milestones.length).toBeGreaterThan(1);
});

test("the sign-in page has one button and shows a notice", async () => {
  const page = String(await signInPage("Sign-in was cancelled."));
  expect(page).toContain('method="post" action="/sign-in"');
  expect(page).toContain("Sign-in was cancelled.");
  expect(String(await signInPage(null))).not.toContain('role="status"');
});

test("the privacy page says what is kept", async () => {
  expect(textOf(String(await privacyPage()))).toContain("five minutes");
});

test("after deleting an account, says what is left to do on GitHub", async () => {
  const done = String(await accountDeletedPage(true));
  expect(done).toContain('href="https://github.com/settings/installations"');
  expect(textOf(done)).not.toContain("couldn't");
  const unreachable = String(await accountDeletedPage(false));
  expect(textOf(unreachable)).toContain("couldn't reach GitHub to end this app's sign-in");
  expect(unreachable).toContain('href="https://github.com/settings/apps/authorizations"');
});

const runs = [
  { title: "Add the page", url: "https://github.com/ann/app/issues/4", need: "waiting" as const },
  { title: "Fix the build", url: "https://github.com/ann/app/issues/5", need: "stuck" as const },
];

test("lists factory runs waiting on the person at the top and on the project's card", async () => {
  const page = await render([
    [repo("app"), detail({ factoryRuns: runs })],
    [repo("onebox"), detail()],
  ]);
  const top = page.slice(0, page.indexOf("<article"));
  expect(top).toContain("Waiting on you");
  expect(top).toContain('href="https://github.com/ann/app/issues/4"');
  expect(top).toMatch(/app.*Add the page.*Waiting on you.*Fix the build.*Stuck/s);
  const card = page.slice(page.indexOf("<article"), page.indexOf("</article>"));
  expect(card).toContain("<dt>Runs</dt>");
  expect(card).toContain('href="https://github.com/ann/app/issues/5"');
});

test("shows no factory section when no run is waiting", async () => {
  const page = await render([[repo("app"), detail()]]);
  expect(page).not.toContain("Waiting on you");
});

test("leaves out runs in hidden repos", async () => {
  const page = await render([[repo("app"), detail({ factoryRuns: runs })]], {
    settings: { pinned: [], hidden: [1] },
  });
  expect(page).not.toContain("Add the page");
});
