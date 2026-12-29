import { serve } from "@hono/node-server";
import { createAuth } from "./auth.ts";
import { readConfig, type Config } from "./config.ts";
import { createGitHub } from "./github.ts";
import { createApp } from "./server.ts";
import { createStore } from "./store.ts";
import { createTracker } from "./tracker.ts";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function loadConfig(): Config {
  try {
    return readConfig(process.env);
  } catch (error) {
    return fail((error as Error).message);
  }
}

const config = loadConfig();
const { baseUrl, clientId, clientSecret, installUrl, port, hostname } = config;
const now = Date.now;
const store = createStore({ path: config.databasePath, key: config.tokenKey, now });
const auth = createAuth({ fetch, store, now, clientId, clientSecret, baseUrl });
const tracker = createTracker({ auth, store, now, github: (token) => createGitHub({ fetch, token }) });
const app = createApp({ auth, store, tracker, baseUrl, installUrl, now });

const server = serve({ fetch: app.fetch, port, hostname }, () =>
  console.log(`Project tracker is at ${baseUrl}`),
);
server.on("error", (error: NodeJS.ErrnoException) =>
  fail(
    error.code === "EADDRINUSE"
      ? `Port ${port} is already in use. Is the tracker already running?`
      : error.message,
  ),
);
setInterval(() => {
  tracker.prune();
  store.dropExpired();
}, 60_000).unref();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close();
    store.close();
    process.exit(0);
  });
}
