import { expect, test } from "vitest";
import { readConfig } from "./config.ts";

const env = {
  GITHUB_APP_CLIENT_ID: "id",
  GITHUB_APP_CLIENT_SECRET: "secret",
  GITHUB_APP_SLUG: "tracker",
  TOKEN_KEY: Buffer.alloc(32, 1).toString("base64"),
};

test("runs on this computer only by default", () => {
  expect(readConfig(env)).toEqual({
    baseUrl: "http://localhost:4400",
    hostname: "127.0.0.1",
    port: 4400,
    clientId: "id",
    clientSecret: "secret",
    installUrl: "https://github.com/apps/tracker/installations/new",
    tokenKey: Buffer.alloc(32, 1),
    databasePath: "data/tracker.db",
  });
});

test("listens for everyone when it has a public address", () => {
  const config = readConfig({
    ...env,
    BASE_URL: "https://tracker.example/",
    PORT: "8080",
    DATABASE_PATH: "/d/t.db",
  });
  expect(config).toMatchObject({
    baseUrl: "https://tracker.example",
    hostname: "0.0.0.0",
    port: 8080,
    databasePath: "/d/t.db",
  });
});

test.each(Object.keys(env))("names %s when it's missing", (name) => {
  expect(() => readConfig({ ...env, [name]: "" })).toThrow(name);
});

test("refuses unsafe or broken values without repeating secrets", () => {
  expect(() => readConfig({ ...env, BASE_URL: "http://tracker.example" })).toThrow("https");
  expect(() => readConfig({ ...env, BASE_URL: "tracker" })).toThrow("BASE_URL");
  expect(() => readConfig({ ...env, PORT: "abc" })).toThrow("PORT");
  expect(() => readConfig({ ...env, TOKEN_KEY: "c2hvcnQ=" })).toThrow(/^(?!.*c2hvcnQ).*TOKEN_KEY/);
});
