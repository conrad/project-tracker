import { expect, test } from "vitest";
import { readConfig } from "../src/config.ts";
import { appManifest, envFile } from "./register-app.ts";

test("asks for read-only access and nothing else", () => {
  const manifest = appManifest("http://localhost:4400", "tracker-1");
  expect(new Set(Object.values(manifest.default_permissions))).toEqual(new Set(["read"]));
  expect(Object.keys(manifest.default_permissions).toSorted()).toEqual([
    "checks",
    "contents",
    "issues",
    "metadata",
    "pull_requests",
    "statuses",
  ]);
  expect(manifest).toMatchObject({
    public: true,
    callback_urls: ["http://localhost:4400/auth/callback"],
    setup_url: "http://localhost:4400/setup",
    setup_on_update: true,
    request_oauth_on_install: false,
  });
  expect(manifest).not.toHaveProperty("hook_attributes");
});

test("writes settings the app accepts", () => {
  const text = envFile({ client_id: "Iv1.x", client_secret: "s3cret", slug: "tracker-1" });
  const env = Object.fromEntries(
    text
      .trim()
      .split("\n")
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
  expect(readConfig(env)).toMatchObject({ clientId: "Iv1.x", clientSecret: "s3cret" });
  expect(envFile({ client_id: "a", client_secret: "b", slug: "c" })).not.toBe(
    envFile({ client_id: "a", client_secret: "b", slug: "c" }),
  );
});

test("refuses values that could add settings", () => {
  expect(() => envFile({ client_id: "a\nB=1", client_secret: "b", slug: "c" })).toThrow();
});
