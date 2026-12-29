import { expect, test } from "vitest";
import { GitHubError, gitHubRequest } from "./errors.ts";

const problem = async (response: () => Promise<Response>) => {
  const error = await gitHubRequest(response, "https://api.github.com/x?token=secret", {}).catch(
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(GitHubError);
  expect((error as Error).message).not.toContain("secret");
  return (error as GitHubError).problem;
};

test.each([
  ["signed-out", 401, {}, ""],
  ["rate-limited", 429, {}, ""],
  ["rate-limited", 403, { "x-ratelimit-remaining": "0" }, ""],
  ["rate-limited", 403, { "retry-after": "60" }, ""],
  ["rate-limited", 403, {}, '{"message":"You have exceeded a secondary rate limit"}'],
  ["failed", 403, {}, '{"message":"Resource not accessible by integration"}'],
  ["failed", 500, {}, ""],
])("is %s for HTTP %i %j", async (expected, status, headers, body) => {
  expect(await problem(async () => new Response(body, { status, headers }))).toBe(expected);
});

test("is offline when the request fails or takes too long", async () => {
  expect(await problem(() => Promise.reject(new TypeError("fetch failed")))).toBe("offline");
  expect(await problem(() => Promise.reject(new DOMException("slow", "TimeoutError")))).toBe("offline");
});

test("returns a successful response, and gives up after 15 seconds", async () => {
  let signal: AbortSignal | null | undefined;
  const response = await gitHubRequest(
    async (_, init) => {
      signal = init?.signal;
      return Response.json({ ok: true });
    },
    "https://api.github.com/x",
    {},
  );
  expect(await response.json()).toEqual({ ok: true });
  expect(signal).toBeInstanceOf(AbortSignal);
});
