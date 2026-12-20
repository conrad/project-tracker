import { expect, test } from "vitest";
import type { Commit, PlanFile, PullRequest, RepoDetail, RepoSummary } from "./model.ts";
import { buildProject } from "./project.ts";

const REPO: RepoSummary = {
  id: 1,
  nameWithOwner: "me/app",
  name: "app",
  url: "https://github.com/me/app",
  pushedAt: "2026-12-10T00:00:00Z",
  isPrivate: false,
};
const commit = (headline: string, date: string): Commit => ({
  headline,
  date,
  url: `https://github.com/me/app/commit/${headline}`,
});
const DAY = (day: number) => `2026-12-${String(day).padStart(2, "0")}T12:00:00Z`;

/** A plan under one milestone unless it has its own headings. Every line was last changed on `day`, by `commit`. */
function plan(text: string, day = 1, commit = "branch"): PlanFile {
  const full = text.includes("## ") ? text : `## M1: Build\n${text}`;
  return { text: full, lines: full.split("\n").map(() => ({ date: DAY(day), commit })) };
}
const pr = (number: number, base: string, head: string, more: Partial<PullRequest> = {}): PullRequest => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/me/app/pull/${number}`,
  isDraft: false,
  checks: null,
  base,
  head,
  fromFork: false,
  headCommit: null,
  plan: null,
  ...more,
});
const build = (detail: Partial<RepoDetail>) =>
  buildProject(REPO, {
    defaultBranch: "main",
    commits: [],
    plan: null,
    planProblem: null,
    planHistory: [],
    prs: [],
    prCount: detail.prs?.length ?? 0,
    factoryRuns: [],
    ...detail,
  });
const states = (detail: Partial<RepoDetail>) =>
  Object.fromEntries(
    build(detail)
      .milestones.flatMap((m) => m.tasks)
      .map((t) => [t.id, t.state]),
  );

test("gives each task the first state that applies", () => {
  expect(
    states({
      plan: plan(
        [
          "- [x] A1: done",
          "- [ ] A2: in review",
          "- [ ] A3: blocked and waiting (needs A5) (blocked: money)",
          "- [ ] A4: waiting (needs A1, A5)",
          "- [ ] A5: ready",
          "- [ ] A6: needs something in review (needs A2)",
          "- [x] A7: done though blocked (blocked: no)",
        ].join("\n"),
      ),
      prs: [pr(1, "main", "a", { plan: plan("- [x] A1: done\n- [x] A2: in review") })],
    }),
  ).toEqual({
    A1: "done",
    A2: "in-review",
    A3: "blocked",
    A4: "waiting",
    A5: "ready",
    A6: "ready",
    A7: "done",
  });
});

test("explains blocked and waiting tasks", () => {
  const tasks = build({ plan: plan("- [x] A1: X\n- [ ] A2: Y (blocked: money)\n- [ ] A3: Z (needs A1, A2)") })
    .milestones[0]?.tasks;
  expect(tasks?.[1]).toMatchObject({ reason: "money" });
  expect(tasks?.[2]).toMatchObject({ waitingOn: ["A2"] });
});

test("links a task in review to the lowest PR in the stack that ticks it", () => {
  const ticked = plan("- [x] A1: X");
  const project = build({
    plan: plan("- [ ] A1: X"),
    prs: [
      pr(4, "b", "c", { plan: ticked }),
      pr(3, "a", "b", { plan: ticked }),
      pr(2, "main", "a", { plan: plan("- [ ] A1: X") }),
    ],
  });
  expect(project.milestones[0]?.tasks[0]?.pr?.number).toBe(3);
});

test("a lower PR number doesn't win over a lower place in the stack", () => {
  const ticked = plan("- [x] A1: X");
  const prs = [
    pr(2, "a", "b", { plan: ticked }),
    pr(9, "main", "a", { plan: ticked }),
    pr(10, "main", "z", { plan: ticked }),
  ];
  expect(build({ plan: plan("- [ ] A1: X"), prs }).milestones[0]?.tasks[0]?.pr?.number).toBe(9);
});

test("PRs based on each other don't hang", () => {
  const ticked = plan("- [x] A1: X");
  const prs = [pr(2, "b", "a", { plan: ticked }), pr(3, "a", "b", { plan: ticked })];
  expect(build({ plan: plan("- [ ] A1: X"), prs }).milestones[0]?.tasks[0]?.state).toBe("in-review");
});

test("a PR from a fork is listed but doesn't change progress", () => {
  const fork = pr(1, "main", "main", { fromFork: true, plan: plan("- [x] A1: X\n- [x] Z9: Extra") });
  const project = build({ plan: plan("- [ ] A1: X"), prs: [fork] });
  expect(project.overall).toEqual({ done: 0, inReview: 0, total: 1 });
  expect(project.prs).toEqual([fork]);
});

test("adds tasks that only an open PR's plan has, once", () => {
  const project = build({
    plan: plan("## M1: Build\n- [x] A1: X\n## M2: Ship\n- [ ] B1: Y"),
    prs: [
      pr(1, "main", "a", {
        plan: plan("## M1: Build\n- [x] A1: X\n- [x] A2: New\n## M3: Later\n- [ ] C1: Z"),
      }),
      pr(2, "a", "b", { plan: plan("## M1: Build\n- [x] A2: New") }),
    ],
  });
  expect(project.milestones.map((m) => [m.title, m.tasks.map((t) => `${t.id} ${t.state}`)])).toEqual([
    ["M1: Build", ["A1 done", "A2 in-review"]],
    ["M2: Ship", ["B1 ready"]],
    ["M3: Later", ["C1 ready"]],
  ]);
  expect(project.overall).toEqual({ done: 1, inReview: 1, total: 4 });
});

test("tasks and ticks a PR only inherited from an old default branch don't count", () => {
  const project = build({
    plan: plan("- [ ] A1: Reopened\n- [ ] A3: Z", 5, "new-main"),
    planHistory: ["new-main", "old-main"],
    prs: [
      pr(1, "main", "stale", {
        plan: plan("- [x] A1: Reopened\n- [ ] A2: Removed\n- [ ] A3: Z", 1, "old-main"),
      }),
    ],
  });
  expect(project.milestones[0]?.tasks.map((t) => `${t.id} ${t.state}`)).toEqual(["A1 ready", "A3 ready"]);
});

test("a plan removed from the default branch isn't brought back by an old PR", () => {
  const prs = [pr(1, "main", "stale", { plan: plan("- [x] A1: X", 1, "old-main") })];
  expect(build({ planHistory: ["removed", "old-main"], prs })).toMatchObject({
    overall: null,
    notices: ["No docs/plan.md"],
  });
});

test("a PR's tick doesn't count for tasks that share an ID", () => {
  const project = build({
    plan: plan("- [ ] A1: One\n- [ ] A1: Two\n- [ ] A2: Z (needs A1)"),
    prs: [pr(1, "main", "a", { plan: plan("- [x] A1: One\n- [ ] A1: Two\n- [ ] A2: Z (needs A1)") })],
  });
  expect(project.milestones[0]?.tasks.map((t) => t.state)).toEqual(["ready", "ready", "waiting"]);
});

test("a task isn't ready while one of two tasks with the ID it needs is open", () => {
  expect(states({ plan: plan("- [x] A1: One\n- [ ] A1: Two\n- [ ] A2: Z (needs A1)") })["A2"]).toBe(
    "waiting",
  );
});

test("tasks without IDs are matched within their milestone", () => {
  const text = "## A\n- [ ] Write tests\n## B\n- [ ] Write tests";
  const prs = [pr(1, "main", "a", { plan: plan(text.replace("[ ]", "[x]")) })];
  const project = build({ plan: plan(text), prs });
  expect(project.milestones.map((m) => m.tasks[0]?.state)).toEqual(["in-review", "ready"]);
});

test("mistakes in a plan that's only on a PR branch are shown", () => {
  const prs = (text: string) => [pr(8, "main", "a", { plan: plan(text) })];
  expect(build({ prs: prs("- [x] A1: X\n- [ ] A1: Y") }).notices).toEqual([
    "docs/plan.md in #8, line 3: Duplicate ID A1",
  ]);
  expect(build({ prs: prs("nothing") }).notices).toEqual(["docs/plan.md in #8, line 1: No tasks found"]);
});

test("matches tasks without an ID by title", () => {
  expect(
    build({ plan: plan("- [ ] Do it"), prs: [pr(1, "main", "a", { plan: plan("- [x] Do it") })] }).overall,
  ).toEqual({
    done: 0,
    inReview: 1,
    total: 1,
  });
});

test("two unrelated tasks without IDs both count", () => {
  expect(build({ plan: plan("- [ ] One\n- [x] Two") }).overall).toEqual({ done: 1, inReview: 0, total: 2 });
});

test.each([
  [
    "the first milestone with work left to start",
    "## A\n- [x] 1: X\n## B\n- [ ] 2: X\n## C\n- [ ] 3: X",
    "B",
  ],
  ["the last milestone when everything is done", "## A\n- [x] 1: X\n## B\n- [x] 2: X", "B"],
])("shows %s", (_, text, title) => {
  expect(build({ plan: plan(text) }).current?.title).toBe(title);
});

test("shows the last milestone still in review when nothing is left to start", () => {
  const project = build({
    plan: plan("## A\n- [ ] 1: X\n## B\n- [x] 2: X"),
    prs: [pr(1, "main", "a", { plan: plan("## A\n- [x] 1: X") })],
  });
  expect(project.current).toMatchObject({ title: "A", progress: { done: 0, inReview: 1, total: 1 } });
});

test("last is the newest ticked task, on the default branch or in review", () => {
  const main = plan("- [x] A1: X\n- [x] A2: Y\n- [ ] A3: Z");
  main.lines = [DAY(1), DAY(5), DAY(5), DAY(9)].map((date) => ({ date, commit: "main" }));
  expect(build({ plan: main, commits: [commit("later", DAY(9))] }).last).toMatchObject({
    text: "A2 Y",
    date: DAY(5),
  });
  const prs = [pr(1, "main", "a", { plan: plan("- [x] A3: Z", 7) })];
  expect(build({ plan: main, prs }).last).toEqual({
    text: "A3 Z",
    date: DAY(7),
    url: "https://github.com/me/app/pull/1",
  });
});

test("last is the newest commit when nothing is ticked", () => {
  const prs = [pr(1, "main", "a", { headCommit: commit("on a branch", DAY(8)) })];
  const commits = [commit("on main", DAY(6)), commit("older", DAY(2))];
  expect(build({ plan: plan("- [ ] A1: X"), commits, prs }).last).toMatchObject({
    text: "on a branch",
    date: DAY(8),
  });
  expect(build({ commits }).last).toMatchObject({ text: "on main" });
});

test("next is the first ready task", () => {
  expect(build({ plan: plan("- [x] A1: X\n- [ ] A2: Y (blocked: no)\n- [ ] A3: Z") }).next).toMatchObject({
    task: { id: "A3" },
  });
});

test("next says why when nothing is ready", () => {
  const review = [pr(1, "main", "a", { plan: plan("- [x] A1: X") })];
  expect(build({ plan: plan("- [x] A1: X") }).next).toEqual({ none: "All tasks are done" });
  expect(build({ plan: plan("- [ ] A1: X"), prs: review }).next).toEqual({
    none: "Remaining tasks are in review",
  });
  expect(build({ plan: plan("- [ ] A1: X\n- [ ] A2: Y (blocked: no)"), prs: review }).next).toEqual({
    none: "Remaining tasks are blocked or waiting",
  });
});

test("uses a plan that so far exists only on a PR branch", () => {
  const project = build({ prs: [pr(1, "main", "a", { plan: plan("- [x] A1: X\n- [ ] A2: Y") })] });
  expect(project.overall).toEqual({ done: 0, inReview: 1, total: 2 });
  expect(project.notices).toEqual([]);
});

test("says when there's no plan", () => {
  expect(build({ commits: [commit("a", DAY(1))] })).toMatchObject({
    milestones: [],
    current: null,
    overall: null,
    next: null,
    notices: ["No docs/plan.md"],
  });
});

test("a plan file that couldn't be read isn't reported as missing", () => {
  expect(build({ planProblem: "docs/plan.md is too large or isn't text" }).notices).toEqual([
    "docs/plan.md is too large or isn't text",
  ]);
});

test("shows plan mistakes with their line", () => {
  expect(build({ plan: plan("- [ ] M1-01: A\n- [ ] M1-01: B") }).notices).toEqual([
    "docs/plan.md line 3: Duplicate ID M1-01",
  ]);
  expect(build({ plan: { text: "# Plan", lines: [] } }).notices).toEqual([
    "docs/plan.md line 1: No tasks found",
  ]);
});

test.each([
  ["plan/a.md", "https://github.com/me/app/blob/main/docs/plan/a.md"],
  ["../README.md#top", "https://github.com/me/app/blob/main/README.md#top"],
  ["https://example.com/a", "https://example.com/a"],
  ["http://example.com/a", null],
  ["javascript:alert(1)", null],
  ["//example.com/a", "https://example.com/a"],
  ["https://", null],
])("links details written as %s", (path, url) => {
  expect(build({ plan: plan(`- [ ] A1: X ([details](${path}))`) }).milestones[0]?.tasks[0]?.detailsUrl).toBe(
    url,
  );
});

test("links details of a task that's only on a PR branch to that branch", () => {
  const prs = [pr(1, "main", "feature/a b", { plan: plan("- [ ] A1: X ([details](a.md))") })];
  expect(build({ prs }).milestones[0]?.tasks[0]?.detailsUrl).toBe(
    "https://github.com/me/app/blob/feature/a%20b/docs/a.md",
  );
});

test("a repo with no commits says so", () => {
  expect(build({ defaultBranch: null })).toMatchObject({
    last: null,
    next: null,
    notices: ["No commits yet"],
  });
});
