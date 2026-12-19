import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  forbidOnly: true,
  workers: 1,
  use: { baseURL: "http://localhost:4411", trace: "retain-on-failure" },
  webServer: {
    command: "node e2e/fake-app.ts",
    url: "http://localhost:4411/healthz",
    reuseExistingServer: false,
  },
});
