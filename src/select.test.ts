import { expect, test } from "vitest";
import type { RepoSummary } from "./model.ts";
import { selectRepos, type Settings } from "./select.ts";

const now = new Date("2026-12-19T12:00:00Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
const repo = (name: string, pushedAt: string | null): RepoSummary => ({
  nameWithOwner: `me/${name}`,
  name,
  url: `https://github.com/me/${name}`,
  pushedAt,
  isPrivate: false,
  defaultBranch: "main",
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
  expect(select(repos, { pinned: ["me/old", "me/p"] })["active"]).toEqual(["p", "old", "a", "b"]);
});

test("hidden beats pinned", () => {
  expect(select([repo("a", daysAgo(1))], { pinned: ["me/a"], hidden: ["me/a"] })).toEqual({
    active: [],
    quiet: [],
    other: [],
    hidden: ["a"],
  });
});

test("a repo that was never pushed is neither active nor quiet", () => {
  expect(select([repo("a", null)])["other"]).toEqual(["a"]);
});
