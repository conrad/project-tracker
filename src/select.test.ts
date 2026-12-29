import { expect, test } from "vitest";
import type { RepoSummary } from "./model.ts";
import { selectRepos, type Settings } from "./select.ts";

const now = new Date("2026-12-19T12:00:00Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
let nextId = 1;
const repo = (name: string, pushedAt: string | null): RepoSummary => ({
  id: nextId++,
  nameWithOwner: `me/${name}`,
  name,
  url: `https://github.com/me/${name}`,
  pushedAt,
  isPrivate: false,
});
const select = (repos: RepoSummary[], settings: Partial<Settings> = {}) => {
  const groups = selectRepos(repos, { pinned: [], hidden: [], ...settings }, now);
  return Object.fromEntries(Object.entries(groups).map(([group, list]) => [group, list.map((r) => r.name)]));
};

test("groups repos by when they were last pushed", () => {
  const repos = [
    repo("d30", daysAgo(30)),
    repo("d31", daysAgo(31)),
    repo("d90", daysAgo(90)),
    repo("d91", daysAgo(91)),
  ];
  expect(select(repos)).toEqual({ active: ["d30"], quiet: ["d31", "d90"], other: ["d91"], hidden: [] });
});

test("puts pinned repos first, then the most recently pushed", () => {
  const repos = [
    repo("old", "2019-01-01T00:00:00Z"),
    repo("b", daysAgo(5)),
    repo("a", daysAgo(1)),
    repo("p", daysAgo(3)),
  ];
  const ids = repos.filter(({ name }) => ["old", "p"].includes(name)).map(({ id }) => id);
  expect(select(repos, { pinned: ids })["active"]).toEqual(["p", "old", "a", "b"]);
});

test("hidden beats pinned", () => {
  const a = repo("a", daysAgo(1));
  expect(select([a], { pinned: [a.id], hidden: [a.id] })).toEqual({
    active: [],
    quiet: [],
    other: [],
    hidden: ["a"],
  });
});

test("a repo that was never pushed is neither active nor quiet", () => {
  expect(select([repo("a", null)])["other"]).toEqual(["a"]);
});

test("shows at most 100 repos, and leaves the rest to be found", () => {
  const recent = Array.from({ length: 98 }, (_, index) => repo(`a${index}`, daysAgo(1)));
  const quiet = Array.from({ length: 5 }, (_, index) => repo(`q${index}`, daysAgo(40 + index)));
  const groups = select([...recent, ...quiet]);
  expect([groups["active"]?.length, groups["quiet"], groups["other"]]).toEqual([
    98,
    ["q0", "q1"],
    ["q2", "q3", "q4"],
  ]);
  const many = Array.from({ length: 103 }, (_, index) => repo(`m${index}`, daysAgo(1)));
  expect([select(many)["active"]?.length, select(many)["other"]?.length]).toEqual([100, 3]);
});
