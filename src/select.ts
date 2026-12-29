import type { RepoSummary } from "./model.ts";

/** Repos by `id`, so a renamed repo keeps its place. */
export type Settings = { pinned: number[]; hidden: number[] };

export type RepoGroups = Record<"active" | "quiet" | "other" | "hidden", RepoSummary[]>;

const DAY = 86_400_000;
const ACTIVE_DAYS = 30;
const QUIET_DAYS = 90;
/** Each repo shown has to be read from GitHub. */
const MAX_SHOWN = 100;

const pushedTime = (repo: RepoSummary) => (repo.pushedAt ? Date.parse(repo.pushedAt) : -Infinity);

export function selectRepos(repos: RepoSummary[], settings: Settings, now: Date): RepoGroups {
  const pinned = new Set(settings.pinned);
  const hidden = new Set(settings.hidden);
  const groups: RepoGroups = { active: [], quiet: [], other: [], hidden: [] };
  const newestFirst = repos.toSorted((a, b) => {
    const [first, second] = [pushedTime(a), pushedTime(b)];
    return first === second ? a.name.localeCompare(b.name) : second - first;
  });
  for (const repo of newestFirst) {
    const days = (now.getTime() - pushedTime(repo)) / DAY;
    if (hidden.has(repo.id)) groups.hidden.push(repo);
    else if (pinned.has(repo.id) || days <= ACTIVE_DAYS) groups.active.push(repo);
    else if (days <= QUIET_DAYS) groups.quiet.push(repo);
    else groups.other.push(repo);
  }
  const isPinned = (repo: RepoSummary) => pinned.has(repo.id);
  groups.active = [...groups.active.filter(isPinned), ...groups.active.filter((repo) => !isPinned(repo))];
  const roomForQuiet = Math.max(0, MAX_SHOWN - groups.active.length);
  groups.other = [...groups.active.splice(MAX_SHOWN), ...groups.quiet.splice(roomForQuiet), ...groups.other];
  return groups;
}
