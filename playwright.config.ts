import path from "node:path";
import { defineConfig } from "@playwright/test";

const e2eDbPath = path.resolve("test-results", "e2e.db");

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:3101",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "pnpm build && pnpm start",
    url: "http://127.0.0.1:3101/api/health",
    reuseExistingServer: false,
    timeout: 30000,
    env: {
      PORT: "3101",
      DATABASE_PATH: e2eDbPath,
    },
  },
});
