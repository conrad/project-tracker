export type GitHubProblem = "signed-out" | "offline" | "rate-limited" | "failed";

/** Messages never include tokens, codes or GitHub's own wording. */
export class GitHubError extends Error {
  readonly problem: GitHubProblem;
  constructor(problem: GitHubProblem, message: string) {
    super(message);
    this.name = "GitHubError";
    this.problem = problem;
  }
}

const TIMEOUT_MS = 15_000;

async function problemOf(response: Response): Promise<GitHubProblem> {
  const { status, headers } = response;
  if (status === 401) return "signed-out";
  if (status === 429) return "rate-limited";
  if (status !== 403) return "failed";
  if (headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after")) return "rate-limited";
  const body = await response.text().catch(() => "");
  return /rate limit/i.test(body) ? "rate-limited" : "failed";
}

/** Sends a request and turns anything but success into a `GitHubError`. */
export async function gitHubRequest(send: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  const path = new URL(url).pathname;
  let response: Response;
  try {
    response = await send(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new GitHubError("offline", `No answer from GitHub for ${path}`);
  }
  if (response.ok) return response;
  throw new GitHubError(await problemOf(response), `GitHub answered ${response.status} for ${path}`);
}

/** Reads a JSON body. A connection can still drop, or the body be cut short, after the headers arrive. */
export async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new GitHubError("offline", "GitHub's answer was cut short");
  }
}
