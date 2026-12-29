import type { Auth } from "./auth.ts";
import { GitHubError, type GitHubProblem } from "./errors.ts";
import type { GitHub } from "./github.ts";
import type { RepoDetail, RepoSummary } from "./model.ts";
import { selectRepos, type Settings } from "./select.ts";
import type { Session, Store } from "./store.ts";

export type RepoResult = { detail: RepoDetail } | { error: string };
export type Snapshot = {
  loadedAt: number;
  installed: boolean;
  repos: RepoSummary[];
  /** By `nameWithOwner`, for repos that are shown. */
  details: Map<string, RepoResult>;
};
export type TrackerState = { snapshot: Snapshot | null; settings: Settings; problem: GitHubProblem | null };
export type Action = "pin" | "unpin" | "hide" | "unhide";
export type Tracker = {
  load(session: Session, options?: { force?: boolean }): Promise<TrackerState>;
  change(session: Session, action: Action, repoId: number): Promise<void>;
  /** Drops a person's data from memory. */
  forget(userId: number): void;
  /** Drops everyone's data older than five minutes, and returns how many people that was. */
  prune(): number;
};

/** One person's data. Replaced, not emptied, by `forget`, so a load still running can't refill it. */
type Person = { snapshot: Snapshot | null; loading: Map<string, Promise<void>> };

const KEEP_MS = 5 * 60_000;
const READS_AT_ONCE = 6;
/** Problems with one repo that would be the same for every repo. */
const AFFECTS_ALL = new Set<GitHubProblem>(["signed-out", "rate-limited"]);

async function readDetails(github: GitHub, repos: RepoSummary[]): Promise<Map<string, RepoResult>> {
  const results = new Map<string, RepoResult>();
  const queue = [...repos];
  let unreachable = 0;
  let reached = 0;
  const readNext = async () => {
    for (let repo = queue.shift(); repo; repo = queue.shift()) {
      try {
        results.set(repo.nameWithOwner, { detail: await github.readRepo(repo) });
        reached++;
      } catch (error) {
        const isOffline = error instanceof GitHubError && error.problem === "offline";
        if (isOffline) unreachable++;
        else reached++;
        // One repo can time out on its own. When none answer, GitHub itself can't be reached.
        const allOffline = reached === 0 && unreachable >= Math.min(READS_AT_ONCE, repos.length);
        if (!(error instanceof GitHubError) || AFFECTS_ALL.has(error.problem) || allOffline) {
          queue.length = 0;
          throw error;
        }
        results.set(repo.nameWithOwner, { error: error.message });
      }
    }
  };
  await Promise.all(Array.from({ length: READS_AT_ONCE }, readNext));
  return results;
}

export function createTracker(deps: {
  auth: Pick<Auth, "accessToken">;
  store: Store;
  github: (token: string) => GitHub;
  now: () => number;
}): Tracker {
  const { auth, store, now } = deps;
  const people = new Map<number, Person>();

  const isFresh = (person: Person) => person.snapshot !== null && now() - person.snapshot.loadedAt < KEEP_MS;

  /** Shown repos whose details aren't in memory, such as an old repo that was just pinned. */
  function missingDetails(snapshot: Snapshot, userId: number): RepoSummary[] {
    const { active, quiet } = selectRepos(snapshot.repos, store.settings(userId), new Date(now()));
    return [...active, ...quiet].filter((repo) => !snapshot.details.has(repo.nameWithOwner));
  }

  async function update(person: Person, session: Session, force: boolean): Promise<void> {
    // Held here because another load can drop the person's data while this one waits.
    const kept = !force && isFresh(person) ? person.snapshot : null;
    if (kept && missingDetails(kept, session.userId).length === 0) return;
    const github = deps.github(await auth.accessToken(session));
    const snapshot = kept ?? {
      loadedAt: now(),
      ...(await github.listRepos(session.userId)),
      details: new Map<string, RepoResult>(),
    };
    const details = await readDetails(github, missingDetails(snapshot, session.userId));
    person.snapshot = { ...snapshot, details: new Map([...snapshot.details, ...details]) };
  }

  async function load(session: Session, { force = false } = {}): Promise<TrackerState> {
    const { userId, key } = session;
    let person = people.get(userId);
    if (!person) people.set(userId, (person = { snapshot: null, loading: new Map() }));
    if (!isFresh(person)) person.snapshot = null;

    let problem: GitHubProblem | null = null;
    try {
      const running = person.loading.get(key);
      if (running) await running;
      else {
        const loading = update(person, session, force).finally(() => person.loading.delete(key));
        person.loading.set(key, loading);
        await loading;
      }
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      problem = error.problem;
    }
    const snapshot = problem === "signed-out" ? null : person.snapshot;
    return { snapshot, settings: store.settings(userId), problem };
  }

  return {
    load,
    async change(session, action, repoId) {
      const { snapshot, settings } = await load(session);
      if (!snapshot?.repos.some(({ id }) => id === repoId)) return;
      if (action === "pin") store.mark(session.userId, repoId, "pinned");
      else if (action === "hide") store.mark(session.userId, repoId, "hidden");
      else if (settings[action === "unpin" ? "pinned" : "hidden"].includes(repoId))
        store.mark(session.userId, repoId, null);
    },
    forget(userId) {
      people.delete(userId);
    },
    prune() {
      let dropped = 0;
      for (const [userId, person] of people) {
        if (isFresh(person) || person.loading.size > 0) continue;
        people.delete(userId);
        dropped++;
      }
      return dropped;
    },
  };
}
