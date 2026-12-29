export type Config = {
  baseUrl: string;
  hostname: string;
  port: number;
  clientId: string;
  clientSecret: string;
  installUrl: string;
  tokenKey: Buffer;
  databasePath: string;
};

const LOCAL = new Set(["localhost", "127.0.0.1"]);

/** Reads settings from the environment. Errors name the setting and never include its value. */
export function readConfig(env: Record<string, string | undefined>): Config {
  const required = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`${name} is missing. Run pnpm register-app, or see README.md.`);
    return value;
  };

  const url = URL.parse(env["BASE_URL"] || "http://localhost:4400");
  if (!url?.hostname) throw new Error("BASE_URL must be a full address, such as https://tracker.example");
  const isLocal = LOCAL.has(url.hostname);
  if (url.protocol !== "https:" && !isLocal) throw new Error("BASE_URL must use https unless it's localhost");
  const port = Number(env["PORT"] || url.port || 4400);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("PORT must be a port number");
  const tokenKey = Buffer.from(required("TOKEN_KEY"), "base64");
  if (tokenKey.length !== 32) throw new Error("TOKEN_KEY must be 32 bytes, written as base64");

  return {
    baseUrl: url.origin,
    hostname: isLocal ? "127.0.0.1" : "0.0.0.0",
    port,
    clientId: required("GITHUB_APP_CLIENT_ID"),
    clientSecret: required("GITHUB_APP_CLIENT_SECRET"),
    installUrl: `https://github.com/apps/${encodeURIComponent(required("GITHUB_APP_SLUG"))}/installations/new`,
    tokenKey,
    databasePath: env["DATABASE_PATH"] || "data/tracker.db",
  };
}
